import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, isAbsolute } from 'node:path';

export const LOW_QUOTA_THRESHOLD = 0.2;
export const EMPTY_QUOTA = Object.freeze({
  available: false,
  updatedAt: null,
  groups: []
});

const BUCKET_META = new Map([
  ['gemini-weekly', { provider: 'gemini', key: 'weekly', label: 'Weekly Limit' }],
  ['gemini-5h', { provider: 'gemini', key: '5h', label: '5-Hour Limit' }],
  ['3p-weekly', { provider: 'claude', key: 'weekly', label: 'Weekly Limit' }],
  ['3p-5h', { provider: 'claude', key: '5h', label: '5-Hour Limit' }]
]);

export function formatResetCountdown(resetTime, now = Date.now()) {
  if (!resetTime) return '';
  const target = Date.parse(resetTime);
  if (!Number.isFinite(target) || target <= 0) return '';
  const diffMs = target - now;
  if (diffMs <= 60_000) return 'Resetting soon';
  const totalMin = Math.floor(diffMs / 60_000);
  const days = Math.floor(totalMin / (60 * 24));
  const hours = Math.floor((totalMin % (60 * 24)) / 60);
  const mins = totalMin % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export function parseQuotaPayload(payload, now = Date.now()) {
  if (!payload || payload.status !== 'SUCCESS' || payload.command?.name !== 'usage') {
    return { available: false, updatedAt: now, groups: [] };
  }
  const rawGroups = Array.isArray(payload.command.data?.groups) ? payload.command.data.groups : [];
  const providerBuckets = {
    gemini: { id: 'gemini', name: 'Gemini Models', buckets: [] },
    claude: { id: 'claude', name: 'Claude & GPT', buckets: [] }
  };

  for (const group of rawGroups) {
    const rawBuckets = Array.isArray(group?.buckets) ? group.buckets : [];
    for (const bucket of rawBuckets) {
      if (!bucket || bucket.disabled === true) continue;
      const meta = BUCKET_META.get(bucket.id);
      if (!meta) continue;
      const fraction = bucket.remaining_fraction;
      if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1) continue;
      const resetTime = typeof bucket.reset_time === 'string' && bucket.reset_time.trim()
        ? bucket.reset_time.trim()
        : null;
      providerBuckets[meta.provider].buckets.push({
        id: bucket.id,
        key: meta.key,
        label: meta.label,
        fraction,
        percentage: Math.round(fraction * 100),
        resetTime,
        countdown: formatResetCountdown(resetTime, now),
        description: typeof bucket.description === 'string' ? bucket.description : ''
      });
    }
  }

  const order = { weekly: 0, '5h': 1 };
  const groups = [providerBuckets.gemini, providerBuckets.claude]
    .filter((g) => g.buckets.length > 0)
    .map((g) => ({
      ...g,
      buckets: g.buckets.sort((a, b) => (order[a.key] ?? 9) - (order[b.key] ?? 9))
    }));

  return {
    available: groups.length > 0,
    updatedAt: now,
    groups
  };
}

export function isLowQuota(quota, provider = 'gemini', threshold = LOW_QUOTA_THRESHOLD) {
  if (!quota?.available || !Array.isArray(quota.groups)) return false;
  const target = provider === 'claude' ? 'claude' : 'gemini';
  const group = quota.groups.find((g) => g.id === target);
  if (!group) return false;
  return group.buckets.some((bucket) => Number.isFinite(bucket.fraction) && bucket.fraction < threshold);
}

export function resolveAgyBinary({ env = process.env, home = homedir() } = {}) {
  const candidates = [];
  if (typeof env.W40K_AGY_BIN === 'string' && isAbsolute(env.W40K_AGY_BIN.trim())) {
    candidates.push(env.W40K_AGY_BIN.trim());
  }
  candidates.push(join(home, '.local', 'bin', 'agy'));
  for (const dir of String(env.PATH || '').split(':')) {
    if (dir && isAbsolute(dir)) candidates.push(join(dir, 'agy'));
  }
  candidates.push('/usr/local/bin/agy', '/opt/homebrew/bin/agy');

  for (const candidate of new Set(candidates)) {
    try {
      if (statSync(candidate).isFile()) {
        accessSync(candidate, constants.X_OK);
        return candidate;
      }
    } catch {}
  }
  return null;
}

export function fetchQuota({ timeoutMs = 15_000, executable } = {}) {
  const bin = executable ?? resolveAgyBinary();
  if (!bin) {
    return Promise.resolve({ available: false, updatedAt: Date.now(), groups: [], error: 'agy binary not found' });
  }
  const childEnv = {
    ...process.env,
    AGY_CLI_DISABLE_AUTO_UPDATE: 'true'
  };
  return new Promise((resolveQuota) => {
    execFile(bin, ['usage', '--json'], { env: childEnv, timeout: timeoutMs, maxBuffer: 256 * 1024 }, (err, stdout) => {
      if (err) {
        resolveQuota({ available: false, updatedAt: Date.now(), groups: [], error: err.message });
        return;
      }
      try {
        const parsed = JSON.parse(stdout);
        resolveQuota(parseQuotaPayload(parsed));
      } catch (parseErr) {
        resolveQuota({ available: false, updatedAt: Date.now(), groups: [], error: parseErr.message });
      }
    });
  });
}
