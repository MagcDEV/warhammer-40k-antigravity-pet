import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { isSafeConversationId } from './state-store.mjs';

const transcriptCache = new Map();

function safeStat(filePath) {
  try {
    return statSync(filePath, { throwIfNoEntry: false });
  } catch {
    return null;
  }
}

export function discoverAppDataDirs({ env = process.env, home = homedir() } = {}) {
  const dirs = [];
  const add = (dir) => {
    if (typeof dir === 'string' && dir && !dirs.includes(dir)) dirs.push(dir);
  };
  for (const candidate of [env.ANTIGRAVITY_EXECUTABLE_DATA_DIR, env.ANTIGRAVITY_APP_DATA_DIR]) {
    if (typeof candidate !== 'string' || !candidate) continue;
    let cur = resolve(candidate);
    for (let i = 0; i < 6; i++) {
      if (safeStat(join(cur, 'brain'))?.isDirectory()) {
        add(cur);
        break;
      }
      if (basename(cur) === 'sidecar_data' || basename(cur) === 'brain') {
        add(dirname(cur));
        break;
      }
      const next = dirname(cur);
      if (next === cur) break;
      cur = next;
    }
  }
  add(join(home, '.gemini', 'antigravity'));
  add(join(home, '.gemini', 'antigravity-cli'));
  return dirs;
}

export function formatModelLabel(rawModel) {
  if (typeof rawModel !== 'string' || !rawModel.trim()) return 'Cogitator Auto';
  const slug = rawModel.trim().toLowerCase();
  if (slug === 'gemini-pro-orchestrator') return 'Orchestrator (Carbon)';
  if (slug === 'gemini-pro-orchestrator-argon') return 'Orchestrator (Argon)';
  return slug
    .replace(/-(?:minimal|(?:extra-|x)?(?:low|high)|medium|max|tiered|none)$/, '')
    .replace(/^(claude-\w+-\d+)-(\d+)/, '$1.$2')
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function inferProvider(model) {
  const slug = typeof model === 'string' ? model.trim().toLowerCase() : '';
  if (slug.startsWith('claude') || slug.startsWith('gpt') || slug.startsWith('3p')) {
    return 'claude';
  }
  return 'gemini';
}

export function inferContextLimit(model) {
  const slug = typeof model === 'string' ? model.trim().toLowerCase() : '';
  if (slug.startsWith('claude') || slug.startsWith('gpt')) return 200_000;
  if (slug.startsWith('gemini')) return 1_000_000;
  return 512_000;
}

export function formatCompactTokens(value) {
  const n = Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
  if (n >= 1_000_000) return `${Number((n / 1_000_000).toFixed(2))}M`;
  if (n >= 1_000) {
    const k = n / 1_000;
    return `${Number(k.toFixed(k < 100 ? 1 : 0))}k`;
  }
  return String(n);
}

const safeTokenCount = (v) => (Number.isSafeInteger(v) && v > 0 ? v : 0);

function stripJsonQuotes(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === 'string') return parsed.trim();
    } catch {}
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function detectOrchestrator(modelsSeen, latestModel) {
  const list = Array.from(modelsSeen);
  const latestLower = (latestModel || '').toLowerCase();
  const hasExplicitOrch = list.some((m) => m.includes('orchestrator'));
  const plannerModel = list.find((m) => /gemini-4-(?:neon|carbon|argon)|gemini-pro-orchestrator/i.test(m)) || '';
  const hasWorker = list.some((m) => /gemini-(?:4-)?helium|gemini-flash-worker/i.test(m));
  const isOrchestrator = hasExplicitOrch || (Boolean(plannerModel) && hasWorker);
  if (!isOrchestrator) {
    return {
      isOrchestrator: false,
      label: formatModelLabel(latestModel),
      activePhaseModel: formatModelLabel(latestModel),
      activePhase: null
    };
  }
  const combined = `${plannerModel} ${latestLower}`;
  let orchLabel = 'Orchestrator';
  if (/neon/i.test(combined)) orchLabel = 'Orchestrator (Neon)';
  else if (/carbon/i.test(combined)) orchLabel = 'Orchestrator (Carbon)';
  else if (/argon/i.test(combined)) orchLabel = 'Orchestrator (Argon)';

  const activePhase = /helium|flash-worker/i.test(latestLower) ? 'Executing' : 'Planning';
  return {
    isOrchestrator: true,
    label: orchLabel,
    activePhaseModel: formatModelLabel(latestModel),
    activePhase
  };
}

export function parseTranscriptText(text) {
  const lines = typeof text === 'string' ? text.split('\n') : [];
  let latestModel = '';
  const modelsSeen = new Set();
  const pendingInvokes = [];
  const spawnedSubagents = {};
  let latestInput = 0;
  let latestCacheRead = 0;
  let latestOutput = 0;
  let totalInput = 0;
  let totalCacheRead = 0;
  let totalOutput = 0;
  let stepCount = 0;
  let hasUsage = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let step;
    try {
      step = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!step || typeof step !== 'object') continue;
    stepCount++;
    const input = safeTokenCount(step.input_tokens);
    const cacheRead = safeTokenCount(step.cache_read_tokens);
    const output = safeTokenCount(step.output_tokens);
    const stepHasTokens = input > 0 || cacheRead > 0 || output > 0;
    if (typeof step.model === 'string' && step.model.trim()) {
      latestModel = step.model.trim();
      modelsSeen.add(latestModel.toLowerCase());
    }
    if (Array.isArray(step.tool_calls)) {
      for (const tc of step.tool_calls) {
        if (!tc || tc.name !== 'invoke_subagent') continue;
        const args = tc.args && typeof tc.args === 'object' ? tc.args : {};
        pendingInvokes.push({
          role: stripJsonQuotes(args.Role ?? args.role) || '',
          typeName: stripJsonQuotes(args.TypeName ?? args.typeName) || 'subagent',
          model: stripJsonQuotes(args.Model ?? args.model) || null
        });
      }
    }
    if (typeof step.content === 'string') {
      if (step.content.includes('Created the following subagent:')) {
        const afterMarker = step.content.slice(step.content.indexOf('Created the following subagent:'));
        const idMatch = afterMarker.match(/"conversationId"\s*:\s*"([0-9a-f-]{8,64})"/i);
        if (idMatch) {
          const cid = idMatch[1];
          const queued = pendingInvokes.shift() || {};
          spawnedSubagents[cid] = {
            conversationId: cid,
            role: queued.role || queued.typeName || 'Battle-Brother',
            typeName: queued.typeName || 'subagent',
            model: queued.model || null,
            completed: false
          };
        }
      }
      if (step.type === 'SYSTEM_MESSAGE') {
        const senderMatch = step.content.match(/sender=([0-9a-f-]{8,64})/i);
        if (senderMatch && spawnedSubagents[senderMatch[1]]) {
          spawnedSubagents[senderMatch[1]].completed = true;
        }
        const idleMatch = step.content.match(/Subagent\s+([0-9a-f-]{8,64})\s+has gone idle/i);
        if (idleMatch && spawnedSubagents[idleMatch[1]]) {
          spawnedSubagents[idleMatch[1]].completed = true;
        }
      }
    }
    if (stepHasTokens) {
      hasUsage = true;
      totalInput += input;
      totalCacheRead += cacheRead;
      totalOutput += output;
      if (step.type === 'PLANNER_RESPONSE' || input + cacheRead >= latestInput + latestCacheRead || input + cacheRead > 0) {
        latestInput = input;
        latestCacheRead = cacheRead;
        latestOutput = output;
      }
    }
  }

  const orch = detectOrchestrator(modelsSeen, latestModel);
  const contextUsed = latestInput + latestCacheRead;
  const contextLimit = inferContextLimit(latestModel);
  const percent = contextLimit > 0 ? Math.min(100, Math.round((contextUsed / contextLimit) * 1000) / 10) : 0;
  const latestDenominator = Math.max(1, latestInput + latestCacheRead);
  const cacheHitRate = hasUsage && contextUsed > 0 ? Math.round((latestCacheRead / latestDenominator) * 1000) / 10 : 0;
  const sessionDenom = Math.max(1, totalInput + totalCacheRead);
  const sessionCacheHitRate = hasUsage && totalInput + totalCacheRead > 0
    ? Math.round((totalCacheRead / sessionDenom) * 1000) / 10
    : 0;

  return {
    available: hasUsage || stepCount > 0,
    model: latestModel || null,
    modelLabel: orch.label,
    isOrchestrator: orch.isOrchestrator,
    activePhase: orch.activePhase,
    activePhaseModel: orch.activePhaseModel,
    modelsSeen: Array.from(modelsSeen),
    provider: inferProvider(latestModel),
    contextUsed,
    contextUsedLabel: formatCompactTokens(contextUsed),
    contextLimit,
    contextLimitLabel: formatCompactTokens(contextLimit),
    percent,
    cacheHitRate,
    sessionCacheHitRate,
    latestOutput,
    totals: {
      inputTokens: totalInput,
      cacheReadTokens: totalCacheRead,
      outputTokens: totalOutput,
      stepCount
    },
    spawnedSubagents
  };
}

export function readTranscriptFile(filePath) {
  const info = safeStat(filePath);
  if (!info || !info.isFile()) return null;
  const fingerprint = `${info.mtimeMs}:${info.size}`;
  const cached = transcriptCache.get(filePath);
  if (cached && cached.fingerprint === fingerprint) {
    return cached.data;
  }
  try {
    const text = readFileSync(filePath, 'utf8');
    const data = parseTranscriptText(text);
    transcriptCache.set(filePath, { fingerprint, data });
    if (transcriptCache.size > 24) {
      const oldestKey = transcriptCache.keys().next().value;
      transcriptCache.delete(oldestKey);
    }
    return data;
  } catch {
    return null;
  }
}

export function readConversationContext(conversationId, { appDataDir, env = process.env, home = homedir() } = {}) {
  const empty = {
    available: false,
    conversationId: null,
    model: null,
    modelLabel: 'Cogitator Auto',
    isOrchestrator: false,
    activePhase: null,
    activePhaseModel: 'Cogitator Auto',
    modelsSeen: [],
    provider: 'gemini',
    contextUsed: 0,
    contextUsedLabel: '0',
    contextLimit: 1_000_000,
    contextLimitLabel: '1M',
    percent: 0,
    cacheHitRate: 0,
    sessionCacheHitRate: 0,
    latestOutput: 0,
    totals: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, stepCount: 0 },
    spawnedSubagents: {}
  };

  if (!isSafeConversationId(conversationId)) return empty;
  const roots = appDataDir ? [appDataDir, ...discoverAppDataDirs({ env, home })] : discoverAppDataDirs({ env, home });
  const tried = new Set();

  for (const root of roots) {
    if (!root || tried.has(root)) continue;
    tried.add(root);
    const candidates = [
      join(root, 'brain', conversationId, '.system_generated', 'logs', 'transcript.jsonl'),
      join(root, 'brain', conversationId, 'transcript.jsonl')
    ];
    for (const filePath of candidates) {
      const parsed = readTranscriptFile(filePath);
      if (parsed) {
        return { ...parsed, conversationId };
      }
    }
  }
  return { ...empty, conversationId };
}
