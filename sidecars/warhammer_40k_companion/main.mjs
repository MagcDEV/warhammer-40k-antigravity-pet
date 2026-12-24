import { readFileSync, watchFile } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SidecarApp, Response } from 'sidecar_sdk';
import {
  VALID_ACTIONS,
  hookStatePath,
  isSafeConversationId,
  nodePathFile,
  quotaCachePath,
  readHookState,
  readJson,
  readSettings,
  saveSettings,
  writeAtomic,
  writeJson
} from '../../scripts/state-store.mjs';
import { formatModelLabel, readConversationContext } from '../../scripts/context-reader.mjs';
import { EMPTY_QUOTA, fetchQuota, formatResetCountdown, isLowQuota } from '../../scripts/quota-client.mjs';

const QUOTA_REFRESH_INTERVAL_MS = 10 * 60_000;
const STALE_WORK_LEASE_MS = 3 * 60_000;
const RECENT_SESSION_WINDOW_MS = 90_000;
const SLEEP_AFTER_IDLE_MS = 5 * 60_000;
const BLESSED_DURATION_MS = 3_600;
const POKED_DURATION_MS = 2_800;

const WORK_STATES = new Set(['thinking', 'coding', 'reading', 'searching', 'running']);

try {
  writeAtomic(nodePathFile, `${process.execPath}\n`);
} catch {}

if (process.platform === 'win32') {
  try {
    const hooksPath = fileURLToPath(new URL('../../hooks.json', import.meta.url));
    const hooksText = readFileSync(hooksPath, 'utf8');
    const updated = hooksText.replaceAll('./scripts/run-hook.sh', 'node ./scripts/hook-bridge.mjs');
    if (updated !== hooksText) writeAtomic(hooksPath, updated);
  } catch {}
}

const sidecarDir = fileURLToPath(new URL('.', import.meta.url));
const logoPath = fileURLToPath(new URL('../../assets/logo.svg', import.meta.url));

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
};

const NO_STORE = { 'Cache-Control': 'no-store' };

let settings = readSettings();
let quotaCache = (() => {
  const saved = readJson(quotaCachePath);
  if (saved && Array.isArray(saved.groups)) {
    return saved;
  }
  return { ...EMPTY_QUOTA };
})();
let quotaInFlight = null;
let lastActivity = Date.now();
let oneShot = null; // { state: 'blessed' | 'poked', until, token }
let lastEventSeq = 0;
let lastHookEventId = null;
let lastStateKey = null;

function withFreshCountdowns(quota, now = Date.now()) {
  if (!quota || !quota.available || !Array.isArray(quota.groups)) {
    return { available: false, updatedAt: quota?.updatedAt ?? null, groups: [] };
  }
  return {
    available: true,
    updatedAt: quota.updatedAt ?? null,
    groups: quota.groups.map((group) => ({
      id: group.id,
      name: group.name,
      buckets: group.buckets.map((bucket) => ({
        ...bucket,
        countdown: formatResetCountdown(bucket.resetTime, now)
      }))
    }))
  };
}

async function refreshQuota() {
  if (quotaInFlight) return quotaInFlight;
  quotaInFlight = (async () => {
    try {
      const next = await fetchQuota();
      if (next.available) {
        quotaCache = next;
        try {
          writeJson(quotaCachePath, next);
        } catch {}
      } else if (!quotaCache.available) {
        quotaCache = { ...EMPTY_QUOTA, updatedAt: next.updatedAt, error: next.error };
      }
    } finally {
      quotaInFlight = null;
    }
    return quotaCache;
  })();
  return quotaInFlight;
}

function resolveSession(hookState, requestedConversationId, now) {
  const sessions = hookState?.sessions && typeof hookState.sessions === 'object' ? hookState.sessions : {};
  if (isSafeConversationId(requestedConversationId) && sessions[requestedConversationId]) {
    return { session: sessions[requestedConversationId], conversationId: requestedConversationId };
  }
  const entries = Object.entries(sessions).filter(([, s]) =>
    s && typeof s === 'object' && Number.isFinite(s.updatedAt) && now - s.updatedAt < RECENT_SESSION_WINDOW_MS
  );
  entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  if (entries.length > 0) {
    return {
      session: entries[0][1],
      conversationId: isSafeConversationId(requestedConversationId) ? requestedConversationId : entries[0][0]
    };
  }
  return {
    session: null,
    conversationId: isSafeConversationId(requestedConversationId)
      ? requestedConversationId
      : (isSafeConversationId(hookState?.latestConversationId) ? hookState.latestConversationId : null)
  };
}

function countActiveSessions(hookState, now) {
  const sessions = hookState?.sessions && typeof hookState.sessions === 'object' ? hookState.sessions : {};
  return Object.values(sessions).filter((s) =>
    s && typeof s === 'object' &&
    s.turnId &&
    Number.isFinite(s.updatedAt) &&
    now - s.updatedAt < STALE_WORK_LEASE_MS
  ).length;
}

function buildSubagentsSummary(hookState, conversationId, context, parentSession, now) {
  const sessions = hookState?.sessions && typeof hookState.sessions === 'object' ? hookState.sessions : {};
  const spawnedMap = context?.spawnedSubagents && typeof context.spawnedSubagents === 'object'
    ? context.spawnedSubagents
    : {};
  const childIds = new Set(Object.keys(spawnedMap));

  if (conversationId) {
    for (const [id, s] of Object.entries(sessions)) {
      if (id === conversationId || !s || typeof s !== 'object') continue;
      if (s.parentConversationId === conversationId || s.rootConversationId === conversationId) {
        childIds.add(id);
      }
    }
  }

  const byId = new Map();

  // 1. Native Antigravity Swarm members (.system_generated/swarm/members.json)
  if (Array.isArray(context?.swarmMembers)) {
    for (const member of context.swarmMembers) {
      if (!member?.conversationId || member.conversationId === conversationId) continue;
      childIds.add(member.conversationId);
      byId.set(member.conversationId, { ...member });
    }
  }

  // 2. Live regular subagents (.system_generated/subagents/*.json + child transcript activity)
  if (Array.isArray(context?.liveSubagents)) {
    for (const sub of context.liveSubagents) {
      if (!sub?.conversationId || sub.conversationId === conversationId || byId.has(sub.conversationId)) continue;
      childIds.add(sub.conversationId);
      byId.set(sub.conversationId, { ...sub });
    }
  }

  // 3. Hook-tracked child sessions (override/enrich with live hook tool & state when present)
  for (const id of childIds) {
    if (conversationId && id === conversationId) continue;
    const subSession = sessions[id];
    const meta = spawnedMap[id];
    const isHookActive = Boolean(
      subSession?.turnId &&
      Number.isFinite(subSession.updatedAt) &&
      now - subSession.updatedAt < STALE_WORK_LEASE_MS &&
      subSession.state !== 'done' &&
      subSession.state !== 'idle'
    );
    if (!isHookActive) continue;
    const existing = byId.get(id);
    byId.set(id, {
      conversationId: id,
      role: existing?.role || meta?.role || meta?.typeName || 'Battle-Brother',
      typeName: existing?.typeName || meta?.typeName || 'subagent',
      state: subSession.state || existing?.state || 'thinking',
      tool: subSession.tool || existing?.tool || null,
      modelLabel: subSession.modelName ? formatModelLabel(subSession.modelName) : (existing?.modelLabel || meta?.model || null),
      updatedAt: Math.max(subSession.updatedAt || 0, existing?.updatedAt || 0),
      working: true,
      isSwarm: Boolean(existing?.isSwarm || meta?.isSwarm),
      active: true
    });
  }

  const activeList = Array.from(byId.values());

  if (parentSession?.pendingSubagent && now - parentSession.pendingSubagent.at < 12_000) {
    const pendingRole = (parentSession.pendingSubagent.role || 'Subagent').toLowerCase();
    const alreadyShown = activeList.some((item) => item.role.toLowerCase() === pendingRole);
    if (!alreadyShown) {
      activeList.push({
        conversationId: 'spawning',
        role: parentSession.pendingSubagent.role || 'Subagent',
        typeName: parentSession.pendingSubagent.typeName || 'subagent',
        state: 'thinking',
        tool: parentSession.pendingSubagent.isSwarm ? 'swarm' : 'invoke_subagent',
        modelLabel: null,
        updatedAt: parentSession.pendingSubagent.at,
        working: true,
        isSwarm: Boolean(parentSession.pendingSubagent.isSwarm),
        active: true
      });
    }
  }

  activeList.sort((a, b) => Number(Boolean(b.working)) - Number(Boolean(a.working)) || (b.updatedAt || 0) - (a.updatedAt || 0));
  const isSwarm = Boolean(context?.isSwarm || activeList.some((item) => item.isSwarm));
  return {
    activeCount: activeList.length,
    totalSpawned: childIds.size,
    isSwarm,
    swarmTitle: context?.swarmTitle || null,
    active: activeList.slice(0, 6)
  };
}

function buildSnapshot(requestedConversationId, now = Date.now()) {
  settings = readSettings();
  const hookState = readHookState();
  const { session, conversationId } = resolveSession(hookState, requestedConversationId, now);
  const context = readConversationContext(conversationId, { appDataDir: session?.appDataDir || undefined, now });
  const quota = withFreshCountdowns(quotaCache, now);
  const boundProvider = settings.quotaProvider === 'auto' ? context.provider : settings.quotaProvider;
  const lowQuota = isLowQuota(quota, boundProvider);

  // Track recent hook activity to wake companion from stasis
  if (session?.updatedAt && session.updatedAt > lastActivity && now - session.updatedAt < 60_000) {
    lastActivity = session.updatedAt;
  }

  let state = 'idle';
  let source = 'idle';
  let activeTool = null;

  // 1. One-shot manual interaction reaction
  if (oneShot && oneShot.until > now) {
    state = oneShot.state;
    source = 'reaction';
  } else {
    oneShot = null;
    // 2. Pinned pose
    if (!settings.autoMode && settings.pinnedAction && VALID_ACTIONS.has(settings.pinnedAction)) {
      state = settings.pinnedAction;
      source = 'pinned';
    } else if (session) {
      // 3. Active hook state
      if (session.errorUntil && session.errorUntil > now) {
        state = 'error';
        source = 'hook';
        activeTool = session.errorTool || session.tool || null;
      } else if (session.until && session.until > now && (session.state === 'done' || session.state === 'error')) {
        state = session.state;
        source = 'hook';
        activeTool = session.tool || null;
      } else if (session.turnId && Number.isFinite(session.updatedAt) && now - session.updatedAt < STALE_WORK_LEASE_MS) {
        state = WORK_STATES.has(session.state) ? session.state : (WORK_STATES.has(session.workState) ? session.workState : 'thinking');
        source = 'hook';
        activeTool = session.tool || null;
      }
    }

    // 4. Low quota omen when idle
    if (source === 'idle' && lowQuota) {
      state = 'low_quota';
      source = 'quota';
    }

    // 5. Stasis sleep after idle timeout
    if (source === 'idle' && now - lastActivity >= SLEEP_AFTER_IDLE_MS) {
      state = 'sleeping';
      source = 'sleep';
    }
  }

  const stateKey = `${state}:${source}:${session?.eventId || ''}:${oneShot?.token || ''}`;
  if (stateKey !== lastStateKey || (session?.eventId && session.eventId !== lastHookEventId)) {
    lastEventSeq++;
    lastStateKey = stateKey;
    if (session?.eventId) lastHookEventId = session.eventId;
  }

  const subagents = buildSubagentsSummary(hookState, conversationId, context, session, now);

  return {
    state,
    source,
    conversationId,
    activeSessionsCount: countActiveSessions(hookState, now),
    eventSeq: lastEventSeq,
    reactionToken: oneShot?.token ?? null,
    lowQuota,
    boundProvider,
    settings,
    context,
    subagents,
    quota,
    hook: session ? {
      event: session.event ?? null,
      eventId: session.eventId ?? null,
      tool: activeTool ?? session.tool ?? null,
      updatedAt: session.updatedAt ?? null,
      turnToolCount: session.turnToolCount ?? 0,
      welcome: Boolean(session.welcome && session.until && session.until > now)
    } : null
  };
}

function serveStatic(filePath, ext) {
  return () => {
    try {
      const content = readFileSync(filePath);
      return new Response(content, {
        status: 200,
        contentType: MIME_TYPES[ext] || 'application/octet-stream',
        headers: NO_STORE
      });
    } catch {
      return new Response('Not found', { status: 404, contentType: 'text/plain', headers: NO_STORE });
    }
  };
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    contentType: MIME_TYPES['.json'],
    headers: NO_STORE
  });
}

const app = new SidecarApp();

app.page('/', serveStatic(join(sidecarDir, 'index.html'), '.html'));
app.page('/index.html', serveStatic(join(sidecarDir, 'index.html'), '.html'));
app.page('/styles.css', serveStatic(join(sidecarDir, 'styles.css'), '.css'));
app.page('/app.js', serveStatic(join(sidecarDir, 'app.js'), '.js'));
app.page('/sprites.js', serveStatic(join(sidecarDir, 'sprites.js'), '.js'));
app.page('/quotes.js', serveStatic(join(sidecarDir, 'quotes.js'), '.js'));
app.page('/sfx.js', serveStatic(join(sidecarDir, 'sfx.js'), '.js'));
app.page('/logo.svg', serveStatic(logoPath, '.svg'));

app.api('/api/state', (data) => {
  return json(buildSnapshot(data?.conversationId));
}, 'GET');

app.api('/api/state', (data) => {
  return json(buildSnapshot(data?.conversationId));
}, 'POST');

app.api('/api/action', (data) => {
  const action = data?.action;
  const now = Date.now();
  lastActivity = now;

  if (action === 'interact') {
    const current = buildSnapshot(data?.conversationId, now);
    const busy = WORK_STATES.has(current.state);
    if (busy) {
      oneShot = {
        state: 'poked',
        until: now + POKED_DURATION_MS,
        token: `${now}-${Math.random().toString(36).slice(2, 8)}`
      };
      return json({ ...buildSnapshot(data?.conversationId, now), sfxCue: 'poked' });
    }
    const nextSettings = saveSettings({ blessingCount: settings.blessingCount + 1 });
    settings = nextSettings;
    oneShot = {
      state: 'blessed',
      until: now + BLESSED_DURATION_MS,
      token: `${now}-${Math.random().toString(36).slice(2, 8)}`
    };
    return json({ ...buildSnapshot(data?.conversationId, now), sfxCue: 'blessed' });
  }

  if (action === 'auto') {
    oneShot = null;
    settings = saveSettings({ autoMode: true, pinnedAction: null });
    return json({ ...buildSnapshot(data?.conversationId, now), sfxCue: 'click' });
  }

  if (typeof action === 'string' && VALID_ACTIONS.has(action)) {
    oneShot = null;
    settings = saveSettings({ autoMode: false, pinnedAction: action });
    return json({ ...buildSnapshot(data?.conversationId, now), sfxCue: action === 'error' ? 'error' : action === 'done' ? 'done' : 'click' });
  }

  return json({ error: 'Unknown action' }, 400);
}, 'POST');

app.api('/api/settings', (data) => {
  lastActivity = Date.now();
  settings = saveSettings(data);
  return json(buildSnapshot(data?.conversationId));
}, 'POST');

app.api('/api/quota/refresh', async (data) => {
  lastActivity = Date.now();
  await refreshQuota();
  return json(buildSnapshot(data?.conversationId));
}, 'POST');

let lastStopId = readHookState()?.lastStopEvent?.id ?? null;
watchFile(hookStatePath, { interval: 400, persistent: false }, () => {
  const stored = readHookState();
  const stopId = stored?.lastStopEvent?.id ?? null;
  if (stopId && stopId !== lastStopId) {
    lastStopId = stopId;
    void refreshQuota();
  }
});

await app.run();
void refreshQuota();
setInterval(() => void refreshQuota(), QUOTA_REFRESH_INTERVAL_MS).unref();
