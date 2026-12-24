import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, normalize } from 'node:path';

export const SESSION_EXPIRY_MS = 30 * 60_000;
export const MAX_SESSIONS = 20;

export function resolveRuntimeDir(override = process.env.W40K_COMPANION_DATA_DIR, home = homedir()) {
  if (typeof override === 'string' && override.length > 0 && isAbsolute(override)) {
    return normalize(override);
  }
  return join(home, '.antigravity-w40k-companion');
}

export const runtimeDir = resolveRuntimeDir();
export const hookStatePath = join(runtimeDir, 'state.json');
export const settingsPath = join(runtimeDir, 'settings.json');
export const quotaCachePath = join(runtimeDir, 'quota-cache.json');
export const nodePathFile = join(runtimeDir, 'node-path');

export const VALID_FACTIONS = new Set(['auto', 'imperium', 'custodes', 'mechanicus', 'warp']);
export const VALID_QUOTA_PROVIDERS = new Set(['auto', 'gemini', 'claude']);
export const VALID_ACTIONS = new Set([
  'idle',
  'thinking',
  'coding',
  'reading',
  'searching',
  'running',
  'done',
  'error',
  'sleeping',
  'blessed',
  'poked',
  'low_quota'
]);

export const DEFAULT_SETTINGS = Object.freeze({
  factionMode: 'auto',
  autoMode: true,
  pinnedAction: null,
  showBubble: true,
  quietBubbles: false,
  sfxEnabled: true,
  showContextCard: true,
  showQuotaCard: true,
  ignoreReducedMotion: false,
  quotaProvider: 'auto',
  blessingCount: 0
});

export function isConversationId(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export function isSafeConversationId(value) {
  return typeof value === 'string' && /^[0-9a-zA-Z_-]{8,64}$/.test(value);
}

export function readJson(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function writeAtomic(filePath, content) {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 10)}`;
  try {
    writeFileSync(tmpPath, content, 'utf8');
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {}
    throw err;
  }
}

export function writeJson(filePath, data) {
  writeAtomic(filePath, JSON.stringify(data, null, 2) + '\n');
}

export function pruneSessions(sessions, now = Date.now()) {
  if (!sessions || typeof sessions !== 'object') return {};
  const entries = Object.entries(sessions).filter(([, state]) =>
    state && typeof state === 'object' &&
    Number.isFinite(state.updatedAt) &&
    now - state.updatedAt < SESSION_EXPIRY_MS
  );
  entries.sort((a, b) => (b[1].updatedAt ?? 0) - (a[1].updatedAt ?? 0));
  return Object.fromEntries(entries.slice(0, MAX_SESSIONS));
}

export function readHookState(filePath = hookStatePath) {
  const raw = readJson(filePath);
  if (!raw || typeof raw !== 'object') {
    return { sessions: {}, lastStopEvent: null, latestConversationId: null };
  }
  return {
    sessions: raw.sessions && typeof raw.sessions === 'object' ? raw.sessions : {},
    lastStopEvent: raw.lastStopEvent ?? null,
    latestConversationId: typeof raw.latestConversationId === 'string' ? raw.latestConversationId : null
  };
}

export function updateHookState(updater, filePath = hookStatePath, now = Date.now()) {
  const current = readHookState(filePath);
  const updated = updater(current, now) ?? current;
  const next = {
    sessions: pruneSessions(updated.sessions, now),
    lastStopEvent: updated.lastStopEvent ?? current.lastStopEvent ?? null,
    latestConversationId: updated.latestConversationId ?? current.latestConversationId ?? null
  };
  writeJson(filePath, next);
  return next;
}

export function normalizeSettings(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const factionMode = VALID_FACTIONS.has(input.factionMode) ? input.factionMode : DEFAULT_SETTINGS.factionMode;
  const quotaProvider = VALID_QUOTA_PROVIDERS.has(input.quotaProvider) ? input.quotaProvider : DEFAULT_SETTINGS.quotaProvider;
  const pinnedAction = typeof input.pinnedAction === 'string' && VALID_ACTIONS.has(input.pinnedAction)
    ? input.pinnedAction
    : null;
  const autoMode = typeof input.autoMode === 'boolean' ? input.autoMode : DEFAULT_SETTINGS.autoMode;
  const blessingCount = Number.isSafeInteger(input.blessingCount) && input.blessingCount >= 0
    ? input.blessingCount
    : DEFAULT_SETTINGS.blessingCount;

  return {
    factionMode,
    autoMode: pinnedAction ? autoMode : true,
    pinnedAction: autoMode ? null : pinnedAction,
    showBubble: typeof input.showBubble === 'boolean' ? input.showBubble : DEFAULT_SETTINGS.showBubble,
    quietBubbles: typeof input.quietBubbles === 'boolean' ? input.quietBubbles : DEFAULT_SETTINGS.quietBubbles,
    sfxEnabled: typeof input.sfxEnabled === 'boolean' ? input.sfxEnabled : DEFAULT_SETTINGS.sfxEnabled,
    showContextCard: typeof input.showContextCard === 'boolean' ? input.showContextCard : DEFAULT_SETTINGS.showContextCard,
    showQuotaCard: typeof input.showQuotaCard === 'boolean' ? input.showQuotaCard : DEFAULT_SETTINGS.showQuotaCard,
    ignoreReducedMotion: typeof input.ignoreReducedMotion === 'boolean' ? input.ignoreReducedMotion : DEFAULT_SETTINGS.ignoreReducedMotion,
    quotaProvider,
    blessingCount
  };
}

export function readSettings(filePath = settingsPath) {
  return normalizeSettings(readJson(filePath));
}

export function saveSettings(patch, filePath = settingsPath) {
  const current = readSettings(filePath);
  const merged = { ...current };
  if (patch && typeof patch === 'object') {
    if (VALID_FACTIONS.has(patch.factionMode)) merged.factionMode = patch.factionMode;
    if (VALID_QUOTA_PROVIDERS.has(patch.quotaProvider)) merged.quotaProvider = patch.quotaProvider;
    if (typeof patch.autoMode === 'boolean') merged.autoMode = patch.autoMode;
    if (patch.pinnedAction === null) merged.pinnedAction = null;
    else if (typeof patch.pinnedAction === 'string' && VALID_ACTIONS.has(patch.pinnedAction)) {
      merged.pinnedAction = patch.pinnedAction;
    }
    if (merged.autoMode) merged.pinnedAction = null;
    for (const key of ['showBubble', 'quietBubbles', 'sfxEnabled', 'showContextCard', 'showQuotaCard', 'ignoreReducedMotion']) {
      if (typeof patch[key] === 'boolean') merged[key] = patch[key];
    }
    if (Number.isSafeInteger(patch.blessingCount) && patch.blessingCount >= 0) {
      merged.blessingCount = patch.blessingCount;
    }
  }
  const normalized = normalizeSettings(merged);
  writeJson(filePath, normalized);
  return normalized;
}
