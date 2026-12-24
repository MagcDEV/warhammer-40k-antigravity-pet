import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, resolve } from 'node:path';
import { isSafeConversationId, updateHookState } from './state-store.mjs';

const EDIT_TOOLS = new Set([
  'write_file',
  'edit_file',
  'replace_file_content',
  'multi_replace_file_content',
  'write_to_file',
  'notebook_edit',
  'create_file',
  'apply_patch'
]);

const READ_TOOLS = new Set([
  'read_file',
  'view_file',
  'view_file_outline',
  'view_code_item',
  'read_resource',
  'read_terminal',
  'list_resources'
]);

const SEARCH_TOOLS = new Set([
  'grep_search',
  'find_by_name',
  'list_dir',
  'search_web',
  'search_marketplace',
  'search_docs',
  'gemini_search_docs',
  'search_health_docs'
]);

const RUN_TOOLS = new Set([
  'run_command',
  'command_status',
  'send_command_input',
  'run_workflow',
  'invoke_subagent',
  'call_mcp_tool',
  'swarm',
  'manage_task',
  'manage_subagents'
]);

export function cleanToolName(rawTool) {
  if (typeof rawTool !== 'string') return null;
  const trimmed = rawTool.trim();
  if (!/^[\w.:/-]{1,160}$/.test(trimmed)) return null;
  return trimmed
    .toLowerCase()
    .replace(/^(?:client:|mcp:[^:]+:|default_api:|cortex_step_type_)+/, '');
}

export function mapToolToState(tool) {
  if (!tool) return 'thinking';
  if (EDIT_TOOLS.has(tool)) return 'coding';
  if (READ_TOOLS.has(tool)) return 'reading';
  if (SEARCH_TOOLS.has(tool) || tool.includes('search') || tool.includes('list') || tool.includes('find')) {
    return 'searching';
  }
  if (RUN_TOOLS.has(tool) || tool.includes('command') || tool.includes('exec')) {
    return 'running';
  }
  if (tool.includes('write') || tool.includes('edit') || tool.includes('patch')) return 'coding';
  if (tool.includes('read') || tool.includes('view')) return 'reading';
  return 'thinking';
}

function didToolFail(payload) {
  const exitCode = payload?.exitCode ?? payload?.exitStatus ?? payload?.toolResult?.exitCode;
  if (payload?.error || payload?.toolResult?.error) return true;
  if (payload?.canceled === true || payload?.cancelled === true) return true;
  if (exitCode != null && exitCode !== '' && Number.isFinite(Number(exitCode)) && Number(exitCode) !== 0) {
    return true;
  }
  return false;
}

function inferAppDataDir(payload) {
  for (const candidate of [payload?.transcriptPath, payload?.artifactDirectoryPath]) {
    if (typeof candidate !== 'string' || !isAbsolute(candidate)) continue;
    let dir = resolve(candidate);
    for (let i = 0; i < 8; i++) {
      const next = dirname(dir);
      if (dir.endsWith('/brain') || dir.endsWith('\\brain')) return next;
      if (next === dir) break;
      dir = next;
    }
  }
  return null;
}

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

function extractPendingSubagent(payload, now, tool = 'invoke_subagent') {
  const args = payload?.toolCall?.args;
  if (tool === 'swarm') {
    const action = stripJsonQuotes(args?.action).toLowerCase();
    if (action !== 'add') return null;
    const name = stripJsonQuotes(args?.name) || 'Swarm Worker';
    return {
      role: name,
      typeName: 'swarm-worker',
      isSwarm: true,
      at: now
    };
  }
  if (!args || typeof args !== 'object') return { role: 'Subagent', typeName: 'subagent', at: now };
  const role = stripJsonQuotes(args.Role ?? args.role) || '';
  const typeName = stripJsonQuotes(args.TypeName ?? args.typeName) || 'subagent';
  return {
    role: role || typeName || 'Subagent',
    typeName,
    at: now
  };
}

function computeNextSession(payload, previous, now) {
  const event = payload?.hookEventName;
  const rawId = payload?.conversationId ?? payload?.conversation_id;
  const conversationId = isSafeConversationId(rawId) ? rawId : 'default';
  const old = previous && previous.conversationId === conversationId ? previous : null;
  const tool = cleanToolName(payload?.toolCall?.name);
  const workState = tool ? mapToolToState(tool) : (old?.workState || 'thinking');
  const appDataDir = inferAppDataDir(payload) ?? old?.appDataDir ?? null;
  const modelName = typeof payload?.modelName === 'string' && payload.modelName !== 'auto'
    ? payload.modelName
    : (old?.modelName ?? null);

  const rawParentId = payload?.parentConversationId ?? payload?.parent_conversation_id;
  const rawRootId = payload?.rootConversationId ?? payload?.root_conversation_id;
  const parentConversationId = isSafeConversationId(rawParentId) ? rawParentId : (old?.parentConversationId ?? null);
  const rootConversationId = isSafeConversationId(rawRootId) ? rawRootId : (old?.rootConversationId ?? null);
  const isSubagent = Boolean(
    payload?.isSubagent === true ||
    parentConversationId ||
    (rootConversationId && rootConversationId !== conversationId) ||
    old?.isSubagent
  );
  const pendingSubagent = old?.pendingSubagent && now - old.pendingSubagent.at < 15_000
    ? old.pendingSubagent
    : null;

  const eventId = randomUUID();
  const base = {
    conversationId,
    parentConversationId,
    rootConversationId,
    isSubagent,
    pendingSubagent,
    appDataDir,
    modelName,
    event,
    eventId,
    updatedAt: now,
    tool: tool ?? old?.tool ?? null,
    workState: old?.workState ?? 'thinking',
    turnId: old?.turnId ?? null,
    turnStartedAt: old?.turnStartedAt ?? null,
    turnToolCount: old?.turnToolCount ?? 0,
    until: null,
    errorUntil: old?.errorUntil > now ? old.errorUntil : null,
    errorTool: old?.errorUntil > now ? old.errorTool : null,
    welcome: false,
    state: 'idle'
  };

  switch (event) {
    case 'SessionStart':
      return {
        ...base,
        state: 'done',
        workState: 'thinking',
        tool: null,
        turnId: null,
        turnStartedAt: null,
        turnToolCount: 0,
        welcome: true,
        until: now + 5000,
        errorUntil: null,
        errorTool: null
      };

    case 'PreInvocation': {
      const turnId = base.turnId ?? eventId;
      return {
        ...base,
        turnId,
        turnStartedAt: base.turnStartedAt ?? now,
        workState: old?.turnId && old?.workState ? old.workState : 'thinking',
        state: old?.turnId && old?.workState ? old.workState : 'thinking'
      };
    }

    case 'PreToolUse': {
      const turnId = base.turnId ?? eventId;
      const spawnedPending = (tool === 'invoke_subagent' || tool === 'swarm')
        ? extractPendingSubagent(payload, now, tool)
        : null;
      const nextPending = spawnedPending || base.pendingSubagent;
      return {
        ...base,
        turnId,
        turnStartedAt: base.turnStartedAt ?? now,
        tool,
        workState,
        state: workState,
        pendingSubagent: nextPending
      };
    }

    case 'PostToolUse': {
      const turnId = base.turnId ?? eventId;
      if (didToolFail(payload)) {
        return {
          ...base,
          turnId,
          turnStartedAt: base.turnStartedAt ?? now,
          turnToolCount: base.turnToolCount + 1,
          tool,
          state: 'error',
          errorUntil: now + 4500,
          errorTool: tool
        };
      }
      return {
        ...base,
        turnId,
        turnStartedAt: base.turnStartedAt ?? now,
        turnToolCount: base.turnToolCount + 1,
        tool,
        workState,
        state: workState
      };
    }

    case 'PostInvocation': {
      const turnId = base.turnId ?? eventId;
      const inError = base.errorUntil && base.errorUntil > now;
      return {
        ...base,
        turnId,
        turnStartedAt: base.turnStartedAt ?? now,
        state: inError ? 'error' : (old?.workState || 'thinking')
      };
    }

    case 'Stop': {
      const stopReason = String(payload?.terminationReason || '')
        .toUpperCase()
        .replace(/^EXECUTOR_TERMINATION_REASON_/, '');
      const hasError = stopReason === 'ERROR' || Boolean(payload?.error);
      const canceled = stopReason === 'USER_CANCELED';
      if (hasError) {
        return {
          ...base,
          turnId: null,
          turnStartedAt: null,
          state: 'error',
          until: now + 5000,
          errorUntil: now + 5000,
          errorTool: tool ?? old?.errorTool ?? null
        };
      }
      if (canceled) {
        return {
          ...base,
          turnId: null,
          turnStartedAt: null,
          state: 'idle',
          until: null
        };
      }
      return {
        ...base,
        turnId: null,
        turnStartedAt: null,
        state: 'done',
        until: now + 6000
      };
    }

    default:
      return base;
  }
}

function readStdin(timeoutMs = 500) {
  return new Promise((resolveInput) => {
    let data = '';
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveInput(data);
    };
    const timer = setTimeout(finish, timeoutMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
      if (data.length > 512_000) finish();
    });
    process.stdin.on('end', finish);
    process.stdin.on('error', finish);
    try {
      process.stdin.resume();
    } catch {
      finish();
    }
  });
}

async function main() {
  let hookEventName = '';
  try {
    const raw = await readStdin(500);
    if (raw.trim()) {
      const payload = JSON.parse(raw);
      if (payload && typeof payload === 'object') {
        hookEventName = typeof payload.hookEventName === 'string' ? payload.hookEventName : '';
        if (hookEventName) {
          const now = Date.now();
          updateHookState((state) => {
            const rawId = payload.conversationId ?? payload.conversation_id;
            const key = isSafeConversationId(rawId) ? rawId : 'default';
            const nextSession = computeNextSession(payload, state.sessions[key], now);
            state.sessions[key] = nextSession;
            state.latestConversationId = key;
            if (hookEventName === 'Stop') {
              state.lastStopEvent = { id: nextSession.eventId, at: now, conversationId: key };
            }
            return state;
          }, undefined, now);
        }
      }
    }
  } catch (err) {
    if (process.env.W40K_DEBUG === '1') {
      process.stderr.write(`[w40k-hook] ${err?.message || err}\n`);
    }
  } finally {
    const output = hookEventName === 'PreToolUse' ? '{"decision":"allow"}\n' : '{}\n';
    process.stdout.write(output);
    process.exit(0);
  }
}

main();
