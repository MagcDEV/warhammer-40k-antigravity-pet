import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { isSafeConversationId } from './state-store.mjs';

const transcriptCache = new Map();
const tailActivityCache = new Map();
const SWARM_ACTIVE_WINDOW_MS = 30 * 60_000;
const SUBAGENT_ACTIVE_WINDOW_MS = 3 * 60_000;
const HOUSEKEEPING_TOOLS = new Set(['swarm_wait', 'update_focus', 'update_steps', 'post_message']);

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
        if (!tc) continue;
        if (tc.name === 'invoke_subagent') {
          const args = tc.args && typeof tc.args === 'object' ? tc.args : {};
          pendingInvokes.push({
            role: stripJsonQuotes(args.Role ?? args.role) || '',
            typeName: stripJsonQuotes(args.TypeName ?? args.typeName) || 'subagent',
            model: stripJsonQuotes(args.Model ?? args.model) || null
          });
        }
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
      if (step.content.includes('"status":"added"') && step.content.includes('"conversation_id"')) {
        const idMatch = step.content.match(/"conversation_id"\s*:\s*"([0-9a-f-]{8,64})"/i);
        const nameMatch = step.content.match(/"name"\s*:\s*"([^"]{1,64})"/i);
        const modelMatch = step.content.match(/"model"\s*:\s*"([^"]{1,80})"/i);
        if (idMatch) {
          const cid = idMatch[1];
          spawnedSubagents[cid] = {
            conversationId: cid,
            role: nameMatch ? nameMatch[1] : 'Swarm Worker',
            typeName: 'worker',
            model: modelMatch ? modelMatch[1] : null,
            isSwarm: true,
            completed: false
          };
        }
      }
      if (step.content.includes('"status":"killed"') && step.content.includes('"name"')) {
        const nameMatch = step.content.match(/"name"\s*:\s*"([^"]{1,64})"/i);
        if (nameMatch) {
          const killedName = nameMatch[1];
          for (const entry of Object.values(spawnedSubagents)) {
            if (entry.isSwarm && entry.role === killedName) {
              entry.completed = true;
            }
          }
        }
      }
      if (step.type === 'SYSTEM_MESSAGE') {
        const senderMatch = step.content.match(/sender=([0-9a-f-]{8,64})/i);
        if (senderMatch && spawnedSubagents[senderMatch[1]] && !spawnedSubagents[senderMatch[1]].isSwarm) {
          spawnedSubagents[senderMatch[1]].completed = true;
        }
        const idleMatch = step.content.match(/Subagent\s+([0-9a-f-]{8,64})\s+has gone idle/i);
        if (idleMatch && spawnedSubagents[idleMatch[1]] && !spawnedSubagents[idleMatch[1]].isSwarm) {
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

function cleanShortTool(raw) {
  if (typeof raw !== 'string') return null;
  return raw.trim().toLowerCase().replace(/^(?:client:|mcp:[^:]+:|default_api:|cortex_step_type_)+/, '') || null;
}

function mapToolToWorkState(tool) {
  if (!tool) return 'thinking';
  if (/write|edit|patch|create_file|apply_patch/.test(tool)) return 'coding';
  if (/read|view|list_resources/.test(tool)) return 'reading';
  if (/search|grep|find|list_dir/.test(tool)) return 'searching';
  if (/run_command|command|exec|browser|workflow|mcp/.test(tool)) return 'running';
  return 'thinking';
}

function readChunk(filePath, offset, length) {
  let fd = null;
  try {
    fd = openSync(filePath, 'r');
    const buf = Buffer.alloc(length);
    const bytesRead = readSync(fd, buf, 0, length, offset);
    return buf.subarray(0, bytesRead).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch {}
    }
  }
}

export function readTranscriptTailActivity(filePath) {
  const info = safeStat(filePath);
  if (!info || !info.isFile()) return null;
  const fingerprint = `${info.mtimeMs}:${info.size}`;
  const cached = tailActivityCache.get(filePath);
  if (cached && cached.fingerprint === fingerprint) {
    return cached.data;
  }

  const tailBytes = Math.min(info.size, 24_576);
  const startOffset = Math.max(0, info.size - tailBytes);
  const tailText = readChunk(filePath, startOffset, tailBytes);
  const lines = tailText.split('\n');
  if (startOffset > 0 && lines.length > 1) lines.shift();

  let lastTool = null;
  let lastMeaningfulTool = null;
  let isRunningStep = false;
  let lastStepType = null;
  let lastModel = null;

  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    let step;
    try {
      step = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!step || typeof step !== 'object') continue;
    if (lastStepType === null) {
      lastStepType = step.type || null;
      if (step.status === 'RUNNING' || step.status === 'IN_PROGRESS') {
        isRunningStep = true;
      }
    }
    if (!lastModel && typeof step.model === 'string' && step.model.trim()) {
      lastModel = step.model.trim();
    }
    if (Array.isArray(step.tool_calls) && step.tool_calls.length > 0) {
      for (let j = step.tool_calls.length - 1; j >= 0; j--) {
        const cleaned = cleanShortTool(step.tool_calls[j]?.name);
        if (!cleaned) continue;
        if (!lastTool) lastTool = cleaned;
        if (!lastMeaningfulTool && !HOUSEKEEPING_TOOLS.has(cleaned)) {
          lastMeaningfulTool = cleaned;
        }
      }
    }
    if (lastTool && lastMeaningfulTool && lastModel) break;
  }

  // Also peek at first 1.5KB to detect if this conversation is a swarm worker spawned by a coordinator
  let parentCoordinatorId = null;
  if (info.size > 0) {
    const headText = startOffset === 0 ? tailText.slice(0, 1536) : readChunk(filePath, 0, Math.min(info.size, 1536));
    if (headText.includes('Your assignment (recorded on the board')) {
      const m = headText.match(/sender=([0-9a-f-]{8,64})/i);
      if (m && isSafeConversationId(m[1])) parentCoordinatorId = m[1];
    }
  }

  const data = {
    updatedAt: info.mtimeMs,
    lastTool,
    lastMeaningfulTool,
    isRunningStep,
    lastStepType,
    lastModel,
    parentCoordinatorId
  };
  tailActivityCache.set(filePath, { fingerprint, data });
  if (tailActivityCache.size > 64) {
    const oldest = tailActivityCache.keys().next().value;
    tailActivityCache.delete(oldest);
  }
  return data;
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function readSwarmAndSubagents(rootDir, conversationId, spawnedSubagents = {}, now = Date.now()) {
  const result = {
    isSwarm: false,
    swarmTitle: null,
    swarmMembers: [],
    liveSubagents: []
  };
  if (!rootDir || !isSafeConversationId(conversationId)) return result;

  const brainDir = join(rootDir, 'brain');
  const convSysDir = join(brainDir, conversationId, '.system_generated');

  // 1. Check native Antigravity Swarm members.json (directly or via coordinator if viewing a worker tab)
  let membersPath = join(convSysDir, 'swarm', 'members.json');
  let membersStat = safeStat(membersPath);
  if (!membersStat?.isFile()) {
    const selfTail = readTranscriptTailActivity(join(convSysDir, 'logs', 'transcript.jsonl'));
    if (selfTail?.parentCoordinatorId && selfTail.parentCoordinatorId !== conversationId) {
      const coordMembersPath = join(brainDir, selfTail.parentCoordinatorId, '.system_generated', 'swarm', 'members.json');
      const coordStat = safeStat(coordMembersPath);
      if (coordStat?.isFile()) {
        membersPath = coordMembersPath;
        membersStat = coordStat;
      }
    }
  }

  const swarmIds = new Set();
  if (membersStat?.isFile()) {
    const parsed = readJsonSafe(membersPath);
    const membersObj = parsed?.members && typeof parsed.members === 'object' ? parsed.members : null;
    if (membersObj) {
      const candidates = [];
      let newestActivity = membersStat.mtimeMs;
      let anyWorking = false;

      for (const [name, info] of Object.entries(membersObj)) {
        if (!info || typeof info !== 'object') continue;
        const cid = info.conversation_id;
        if (!isSafeConversationId(cid) || cid === conversationId) continue;
        if (name === 'coordinator' || info.role === 'coordinator') continue;
        swarmIds.add(cid);

        const phase = String(info.phase || '').toUpperCase();
        const desired = String(info.desired_state || '').toUpperCase();
        if (info.killed === true || phase === 'KILLED' || phase === 'STOPPED' || desired === 'KILLED') {
          continue;
        }

        const workerTranscript = join(brainDir, cid, '.system_generated', 'logs', 'transcript.jsonl');
        const tail = readTranscriptTailActivity(workerTranscript);
        const updatedAt = Math.max(tail?.updatedAt || 0, membersStat.mtimeMs);
        if (tail?.updatedAt && tail.updatedAt > newestActivity) newestActivity = tail.updatedAt;

        const isWorking = Boolean(
          info.wake_mode === 'working' ||
          tail?.isRunningStep ||
          (tail?.updatedAt && now - tail.updatedAt < 25_000 && tail?.lastTool && tail.lastTool !== 'swarm_wait')
        );
        if (isWorking) anyWorking = true;

        const displayTool = isWorking
          ? (tail?.lastTool && !HOUSEKEEPING_TOOLS.has(tail.lastTool) ? tail.lastTool : (tail?.lastMeaningfulTool || null))
          : (tail?.lastTool && tail.lastTool !== 'swarm_wait' && !HOUSEKEEPING_TOOLS.has(tail.lastTool) ? tail.lastTool : null);

        candidates.push({
          conversationId: cid,
          role: name,
          typeName: 'swarm-worker',
          state: isWorking ? mapToolToWorkState(displayTool) : 'waiting',
          tool: displayTool,
          modelLabel: formatModelLabel(info.applied_model || info.model || info.desired_model || tail?.lastModel || ''),
          updatedAt,
          working: isWorking,
          isSwarm: true,
          active: true
        });
      }

      if (candidates.length > 0 && (anyWorking || now - newestActivity < SWARM_ACTIVE_WINDOW_MS)) {
        candidates.sort((a, b) => Number(b.working) - Number(a.working) || (b.updatedAt || 0) - (a.updatedAt || 0));
        result.isSwarm = true;
        result.swarmTitle = typeof parsed.title === 'string' ? parsed.title : null;
        result.swarmMembers = candidates;
      }
    }
  }

  // 2. Check native .system_generated/subagents/*.json for active invoke_subagent children
  const subagentsDir = join(convSysDir, 'subagents');
  if (safeStat(subagentsDir)?.isDirectory()) {
    let files = [];
    try {
      files = readdirSync(subagentsDir).filter((f) => f.endsWith('.json'));
    } catch {}
    for (const file of files) {
      const desc = readJsonSafe(join(subagentsDir, file));
      const cid = desc?.conversationId;
      if (!isSafeConversationId(cid) || cid === conversationId || swarmIds.has(cid)) continue;
      if (desc?.state === 'SUBAGENT_STATE_KILLED') continue;

      const meta = spawnedSubagents[cid];
      if (meta?.completed) continue;

      const childTranscript = join(brainDir, cid, '.system_generated', 'logs', 'transcript.jsonl');
      const tail = readTranscriptTailActivity(childTranscript);
      const isRecent = Boolean(tail?.updatedAt && now - tail.updatedAt < SUBAGENT_ACTIVE_WINDOW_MS);
      const isActive = Boolean(tail?.isRunningStep || (isRecent && !meta?.completed));
      if (!isActive) continue;

      const role = desc?.subagentDescriptor?.role || meta?.role || desc?.subagentDescriptor?.typeName || 'Battle-Brother';
      const typeName = desc?.subagentDescriptor?.typeName || meta?.typeName || 'subagent';
      const tool = tail?.lastTool && !HOUSEKEEPING_TOOLS.has(tail.lastTool)
        ? tail.lastTool
        : (tail?.lastMeaningfulTool || null);

      result.liveSubagents.push({
        conversationId: cid,
        role,
        typeName,
        state: mapToolToWorkState(tool),
        tool,
        modelLabel: tail?.lastModel ? formatModelLabel(tail.lastModel) : (meta?.model || null),
        updatedAt: tail?.updatedAt || now,
        working: true,
        isSwarm: false,
        active: true
      });
    }
  }

  return result;
}

export function readConversationContext(conversationId, { appDataDir, env = process.env, home = homedir(), now = Date.now() } = {}) {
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
    spawnedSubagents: {},
    isSwarm: false,
    swarmTitle: null,
    swarmMembers: [],
    liveSubagents: []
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
        const swarmAndSubs = readSwarmAndSubagents(root, conversationId, parsed.spawnedSubagents, now);
        return { ...parsed, ...swarmAndSubs, conversationId };
      }
    }
  }
  return { ...empty, conversationId };
}
