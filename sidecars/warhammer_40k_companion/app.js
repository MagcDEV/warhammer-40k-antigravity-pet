(function () {
'use strict';

const { COMPANIONS, SPRITE_DATA, SKULL_SPRITES, getAvatar, getSpriteUri, getWeaponFrames, statusFxOverlay, renderCompanionMarkup, renderSquadSkulls } = window.W40KSprites;
const { ACTIVITY_LABELS, STATE_LABELS, pickQuote } = window.W40KQuotes;
const { playCue } = window.W40KSfx;

const $ = (id) => document.getElementById(id);

const GAUGE_CIRCUMFERENCE = 2 * Math.PI * 19; // r=19
const POLL_INTERVAL_MS = 1500;
const DEFAULT_BUBBLE_DURATION_MS = 14000;
const MIN_AUTO_BUBBLE_MS = 6500;
const REACTION_PIN_MS = 7000;
const ATTACK_SHOWCASE_MS = 3400;

// Choreographed 4-beat anime combat timing & GPU transform physics
const WEAPON_BEATS = [
  { duration: 215, x: '-5px', y: '3px', rot: '-3deg', sx: '0.98', sy: '0.96' },
  { duration: 165, x: '9px', y: '-7px', rot: '3.2deg', sx: '1.04', sy: '1.03' },
  { duration: 200, x: '3px', y: '1px', rot: '-2.2deg', sx: '1.02', sy: '0.99' },
  { duration: 265, x: '-2px', y: '0px', rot: '0.5deg', sx: '1.0', sy: '1.0' }
];

let snapshot = null;
let activeFaction = 'imperium';
let detectedThemeFaction = 'imperium';
let detectedThemeHint = '';
let renderedSpriteKey = '';
let selectedQuotaProvider = null;
let lastEventSeq = -1;
let lastShownState = null;
let lastQuoteText = '';
let bubbleTimer = null;
let bubbleShownAt = 0;
let bubblePinnedUntil = 0;
let bubbleHovering = false;
let bubbleDurationMs = (() => {
  try {
    const saved = localStorage.getItem('w40k_bubble_duration');
    if (saved === '0' || saved === '14000' || saved === '25000') return Number(saved);
  } catch {}
  return DEFAULT_BUBBLE_DURATION_MS;
})();
let localAttackUntil = 0;
let localAttackTimer = null;
let weaponFrameTimer = null;
let weaponFrameIndex = 0;
let lastSfxReactionToken = null;
let lastStateForSfx = null;
let lastActiveSubagentCount = 0;
let activeLayerName = 'a';
let displayedSpriteSrc = '';
let renderedFxKey = '';
let renderedSquadKey = '';
let previewSquadActive = false;

const PREVIEW_SUBAGENTS = {
  activeCount: 4,
  totalSpawned: 4,
  active: [
    { conversationId: 'preview-1', role: 'Auspex Scout', typeName: 'research', state: 'searching', tool: 'search_web', active: true },
    { conversationId: 'preview-2', role: 'Scribe Magos', typeName: 'coder', state: 'coding', tool: 'edit_file', active: true },
    { conversationId: 'preview-3', role: 'Vox Operator', typeName: 'browser', state: 'running', tool: 'run_command', active: true },
    { conversationId: 'preview-4', role: 'Relic Sentinel', typeName: 'reviewer', state: 'thinking', tool: 'review', active: true }
  ]
};

function resolveConversationId() {
  const live = window.sidecar?.conversationId;
  if (typeof live === 'string' && live.length >= 8) return live;
  const fromUrl = new URLSearchParams(window.location.search).get('conversationId');
  if (fromUrl && fromUrl.length >= 8) return fromUrl;
  return undefined;
}

async function apiFetch(path, options = {}) {
  const fetcher = window.sidecar?.fetch?.bind(window.sidecar) || window.fetch.bind(window);
  const res = await fetcher(path, options);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return res.json();
}

function parseRgb(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1);
    if (hex.length === 3) {
      return [
        parseInt(hex[0] + hex[0], 16),
        parseInt(hex[1] + hex[1], 16),
        parseInt(hex[2] + hex[2], 16)
      ];
    }
    if (hex.length >= 6) {
      return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16)
      ];
    }
  }
  const m = trimmed.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  const colorValue = /^\d+(?:\.\d+)?\s+\d+(?:\.\d+)?%\s+\d+(?:\.\d+)?%$/.test(trimmed)
    ? `hsl(${trimmed})`
    : trimmed;
  try {
    const probe = document.createElement('canvas');
    probe.width = 1;
    probe.height = 1;
    const ctx = probe.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#000000';
    ctx.fillStyle = colorValue;
    ctx.fillRect(0, 0, 1, 1);
    const data = ctx.getImageData(0, 0, 1, 1).data;
    return [data[0], data[1], data[2]];
  } catch {
    return null;
  }
}

function rgbLuminance([r, g, b]) {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function detectFactionFromHostTheme() {
  const styles = getComputedStyle(document.documentElement);
  const rawBg = styles.getPropertyValue('--background').trim();
  const rawPrimary = styles.getPropertyValue('--primary').trim();
  const bg = parseRgb(rawBg);
  const primary = parseRgb(rawPrimary);

  if (bg && rgbLuminance(bg) > 0.56) {
    return { faction: 'custodes', hint: '' };
  }
  if (primary) {
    const [r, g, b] = primary;
    if ((b > g + 25 && r > g + 15) || (r > 140 && b > 80 && g < 110)) {
      return { faction: 'imperium', hint: 'warp' };
    }
  }
  if (bg) {
    const [r, g, b] = bg;
    if (b > r + 6 && b > g + 8) {
      return { faction: 'imperium', hint: 'warp' };
    }
  }
  return { faction: 'imperium', hint: '' };
}

function applyFaction(factionMode = snapshot?.settings?.factionMode || 'auto') {
  const detected = detectFactionFromHostTheme();
  detectedThemeFaction = detected.faction;
  detectedThemeHint = detected.hint;
  const normalizedMode = factionMode === 'warp' ? 'imperium' : factionMode;
  const nextFaction = normalizedMode === 'auto' ? detectedThemeFaction : normalizedMode;
  activeFaction = COMPANIONS[nextFaction] ? nextFaction : 'imperium';
  document.documentElement.setAttribute('data-faction', activeFaction);
  if (detectedThemeHint && activeFaction === 'imperium' && (normalizedMode === 'auto' || factionMode === 'warp')) {
    document.documentElement.setAttribute('data-theme-hint', detectedThemeHint);
  } else {
    document.documentElement.removeAttribute('data-theme-hint');
  }

  const meta = COMPANIONS[activeFaction];
  $('companion-name').textContent = meta.name;
  $('companion-subtitle').textContent = meta.subtitle;
  const avatarEl = $('brand-avatar');
  if (avatarEl) {
    avatarEl.src = getAvatar(activeFaction);
  }
  $('meta-detected-theme').textContent = detectedThemeHint === 'warp'
    ? 'Warp Rift'
    : COMPANIONS[detectedThemeFaction].themeLabel;

  try {
    window.sidecar?.ui?.setTabTitle?.(`${meta.shortName} · 40K`);
  } catch {}

  document.querySelectorAll('[data-faction-choice]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.factionChoice === normalizedMode));
  });

  if (snapshot) {
    const subagents = getEffectiveSubagents(snapshot);
    updateSprite(activeFaction, effectiveDisplayState(snapshot), Number(subagents?.activeCount) || 0, subagents?.active);
  }
}

function reducedMotionActive() {
  if (snapshot?.settings?.ignoreReducedMotion) return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function preloadSprites() {
  if (!SPRITE_DATA) return;
  for (const faction of Object.keys(SPRITE_DATA)) {
    const map = SPRITE_DATA[faction];
    if (!map) continue;
    for (const key of Object.keys(map)) {
      const uri = map[key];
      if (!uri || typeof uri !== 'string') continue;
      const img = new Image();
      img.src = uri;
      if (typeof img.decode === 'function') {
        img.decode().catch(() => {});
      }
    }
  }
  if (SKULL_SPRITES) {
    for (const key of Object.keys(SKULL_SPRITES)) {
      const uri = SKULL_SPRITES[key];
      if (!uri || typeof uri !== 'string') continue;
      const img = new Image();
      img.src = uri;
      if (typeof img.decode === 'function') {
        img.decode().catch(() => {});
      }
    }
  }
}

function getStageElements() {
  const host = $('sprite-host');
  if (!host) return null;
  let stage = host.querySelector('.chibi-stage');
  if (!stage) {
    host.innerHTML = renderCompanionMarkup(activeFaction, 'idle', 0);
    stage = host.querySelector('.chibi-stage');
    activeLayerName = 'a';
    displayedSpriteSrc = stage?.querySelector('[data-layer="a"]')?.src || '';
  }
  return {
    stage,
    rig: stage?.querySelector('.chibi-rig'),
    layerA: stage?.querySelector('[data-layer="a"]'),
    layerB: stage?.querySelector('[data-layer="b"]'),
    fxHost: stage?.querySelector('.fx-host'),
    squadHost: stage?.querySelector('.squad-fx-host')
  };
}

function applyPoseTransform(stage, beat) {
  if (!stage) return;
  if (!beat) {
    stage.style.setProperty('--pose-x', '0px');
    stage.style.setProperty('--pose-y', '0px');
    stage.style.setProperty('--pose-rot', '0deg');
    stage.style.setProperty('--pose-sx', '1');
    stage.style.setProperty('--pose-sy', '1');
    return;
  }
  stage.style.setProperty('--pose-x', beat.x);
  stage.style.setProperty('--pose-y', beat.y);
  stage.style.setProperty('--pose-rot', beat.rot);
  stage.style.setProperty('--pose-sx', beat.sx);
  stage.style.setProperty('--pose-sy', beat.sy);
}

function crossfadeToSprite(uri, beat = null) {
  const els = getStageElements();
  if (!els || !els.layerA || !els.layerB || !uri) return;
  applyPoseTransform(els.stage, beat);
  if (uri === displayedSpriteSrc) return;
  displayedSpriteSrc = uri;

  const incoming = activeLayerName === 'a' ? els.layerB : els.layerA;
  const outgoing = activeLayerName === 'a' ? els.layerA : els.layerB;
  activeLayerName = activeLayerName === 'a' ? 'b' : 'a';

  if (incoming.src !== uri) {
    incoming.src = uri;
  }
  const meta = COMPANIONS[activeFaction];
  if (meta) {
    incoming.alt = `${meta.subtitle} — ${effectiveDisplayState(snapshot)}`;
    incoming.removeAttribute('aria-hidden');
    outgoing.alt = '';
    outgoing.setAttribute('aria-hidden', 'true');
  }
  requestAnimationFrame(() => {
    incoming.classList.add('is-active');
    outgoing.classList.remove('is-active');
  });
}

function effectiveDisplayState(snap) {
  if (Date.now() < localAttackUntil) return 'attack';
  return snap?.state || 'idle';
}

function stopWeaponAnimator() {
  if (weaponFrameTimer) {
    clearTimeout(weaponFrameTimer);
    weaponFrameTimer = null;
  }
}

function runWeaponBeat(faction) {
  if (document.hidden) {
    stopWeaponAnimator();
    return;
  }
  const frames = getWeaponFrames ? getWeaponFrames(faction) : [];
  if (!frames.length) return;
  const idx = weaponFrameIndex % frames.length;
  const beat = WEAPON_BEATS[idx % WEAPON_BEATS.length];
  crossfadeToSprite(frames[idx], beat);
  weaponFrameIndex = (idx + 1) % frames.length;
  weaponFrameTimer = setTimeout(() => runWeaponBeat(faction), beat.duration);
}

function syncWeaponAnimator(faction, state) {
  stopWeaponAnimator();
  const els = getStageElements();
  if (state !== 'attack' && state !== 'running') {
    if (els?.stage) {
      els.stage.classList.remove('is-combat');
      applyPoseTransform(els.stage, null);
    }
    return;
  }
  if (els?.stage) els.stage.classList.add('is-combat');
  const frames = getWeaponFrames ? getWeaponFrames(faction) : [];
  if (!frames.length) return;
  if (reducedMotionActive() || document.hidden) {
    crossfadeToSprite(frames[1] || frames[0], null);
    return;
  }
  weaponFrameIndex = 0;
  runWeaponBeat(faction);
}

function getEffectiveSubagents(snap) {
  const real = snap?.subagents;
  if (real && Number(real.activeCount) > 0) return real;
  if (previewSquadActive) return PREVIEW_SUBAGENTS;
  return real || { activeCount: 0, totalSpawned: 0, active: [] };
}

function syncSquadSkullsOverlay(faction, activeCount, activeItems = null) {
  const els = getStageElements();
  if (!els?.squadHost) return;
  const clamped = Math.min(4, Math.max(0, Number(activeCount) || 0));
  const items = Array.isArray(activeItems) ? activeItems.slice(0, clamped) : [];
  const sig = items.map((it) => `${it?.state || ''}:${it?.tool || ''}:${it?.role || ''}`).join('|');
  const key = `${faction}:${clamped}:${sig}`;
  if (key === renderedSquadKey) return;
  renderedSquadKey = key;
  els.squadHost.innerHTML = clamped > 0 && renderSquadSkulls ? renderSquadSkulls(clamped, faction, items) : '';
}

function updateSprite(faction, state, activeSubagentCount = 0, activeItems = null) {
  const els = getStageElements();
  if (!els?.stage || !els.rig) return;

  const isCombat = state === 'attack' || state === 'running';
  els.stage.className = `chibi-stage state-${state}${isCombat ? ' is-combat' : ''}`;
  els.rig.className = `chibi-rig state-${state}`;

  const fxKey = `${faction}:${state}`;
  if (fxKey !== renderedFxKey) {
    renderedFxKey = fxKey;
    if (els.fxHost && statusFxOverlay) {
      els.fxHost.innerHTML = statusFxOverlay(faction, state);
    }
  }

  syncSquadSkullsOverlay(faction, activeSubagentCount, activeItems);

  if (fxKey === renderedSpriteKey) {
    if (isCombat && !weaponFrameTimer && !reducedMotionActive()) {
      syncWeaponAnimator(faction, state);
    }
    return;
  }
  renderedSpriteKey = fxKey;
  if (isCombat) {
    syncWeaponAnimator(faction, state);
  } else {
    stopWeaponAnimator();
    applyPoseTransform(els.stage, null);
    crossfadeToSprite(getSpriteUri(faction, state), null);
  }
}

function scheduleBubbleHide(delayMs = bubbleDurationMs) {
  clearTimeout(bubbleTimer);
  if (bubbleHovering || delayMs === 0) return;
  bubbleTimer = setTimeout(() => {
    if (bubbleHovering) return;
    $('vox-bubble').hidden = true;
    const dots = $('thought-dots');
    if (dots) dots.hidden = true;
  }, delayMs);
}

function showBubble(text, { force = false, priority = false, pinMs = 0 } = {}) {
  const settings = snapshot?.settings;
  const bubble = $('vox-bubble');
  const dots = $('thought-dots');
  if (settings && !settings.showBubble) {
    clearTimeout(bubbleTimer);
    bubble.hidden = true;
    if (dots) dots.hidden = true;
    return;
  }
  const now = Date.now();
  const displayState = effectiveDisplayState(snapshot);
  if (!force && settings?.quietBubbles && !['done', 'error', 'low_quota', 'blessed', 'poked', 'attack'].includes(displayState)) {
    return;
  }
  if (!force && !priority) {
    if (!bubble.hidden && (now < bubblePinnedUntil || now - bubbleShownAt < MIN_AUTO_BUBBLE_MS)) {
      return;
    }
  }
  $('vox-bubble-text').textContent = text;
  bubble.hidden = false;
  if (dots) dots.hidden = false;
  bubbleShownAt = now;
  if (pinMs > 0) {
    bubblePinnedUntil = Math.max(bubblePinnedUntil, now + pinMs);
  }
  scheduleBubbleHide(bubbleDurationMs);
}

function triggerLocalAttack() {
  localAttackUntil = Date.now() + ATTACK_SHOWCASE_MS;
  clearTimeout(localAttackTimer);
  playCue('attack', activeFaction, Boolean(snapshot?.settings?.sfxEnabled));
  const quote = pickQuote(activeFaction, 'attack', lastQuoteText);
  lastQuoteText = quote;
  if (snapshot) {
    render(snapshot, { skipBubble: true });
  } else {
    updateSprite(activeFaction, 'attack');
  }
  showBubble(quote, { force: true, pinMs: REACTION_PIN_MS });
  localAttackTimer = setTimeout(() => {
    localAttackUntil = 0;
    if (snapshot) {
      render(snapshot, { skipBubble: true });
    } else {
      updateSprite(activeFaction, 'idle');
    }
  }, ATTACK_SHOWCASE_MS + 60);
}

function renderSquad(subagents) {
  const bar = $('squad-bar');
  const countEl = $('squad-count');
  const chipsEl = $('squad-chips');
  if (!bar || !countEl || !chipsEl) return;
  const titleEl = bar.querySelector('.squad-title');
  const activeCount = Number(subagents?.activeCount) || 0;
  const items = Array.isArray(subagents?.active) ? subagents.active : [];
  if (activeCount <= 0) {
    bar.hidden = true;
    chipsEl.innerHTML = '';
    countEl.textContent = '0';
    lastActiveSubagentCount = 0;
    return;
  }
  bar.hidden = false;
  if (titleEl) {
    titleEl.textContent = subagents?.isSwarm ? '⚔ Swarm Deployed' : '⚔ Squad Deployed';
  }
  countEl.textContent = String(activeCount);
  chipsEl.textContent = '';
  for (const item of items) {
    const chip = document.createElement('span');
    chip.className = 'squad-chip';
    const dot = document.createElement('span');
    dot.className = item.state === 'waiting' ? 'squad-chip-dot is-waiting' : 'squad-chip-dot';
    dot.setAttribute('aria-hidden', 'true');
    const roleSpan = document.createElement('span');
    roleSpan.textContent = item.role || 'Battle-Brother';
    chip.appendChild(dot);
    chip.appendChild(roleSpan);
    if (item.tool || item.state) {
      const toolSpan = document.createElement('span');
      toolSpan.className = 'squad-chip-tool';
      toolSpan.textContent = `· ${item.tool || item.state}`;
      chip.appendChild(toolSpan);
    }
    chipsEl.appendChild(chip);
  }
  if (activeCount > lastActiveSubagentCount && lastActiveSubagentCount >= 0 && lastEventSeq !== -1) {
    playCue('click', activeFaction, Boolean(snapshot?.settings?.sfxEnabled));
    const q = pickQuote(activeFaction, 'squad', lastQuoteText);
    lastQuoteText = q;
    showBubble(q, { priority: true, pinMs: REACTION_PIN_MS });
  }
  lastActiveSubagentCount = activeCount;
}

function renderContext(ctx, activeSessionsCount, subagents) {
  const card = $('context-card');
  const visible = snapshot?.settings?.showContextCard !== false;
  card.hidden = !visible;
  if (!visible || !ctx) return;

  $('context-model-pill').textContent = ctx.modelLabel || 'Cogitator Auto';
  const phaseEl = $('tok-phase');
  if (phaseEl) {
    phaseEl.textContent = ctx.isOrchestrator && ctx.activePhase
      ? `${ctx.activePhase} · ${ctx.activePhaseModel || ctx.modelLabel}`
      : (ctx.modelLabel || 'Cogitator Auto');
  }
  $('context-used').textContent = ctx.contextUsedLabel || '0';
  $('context-limit').textContent = ctx.contextLimitLabel || '1M';

  const pct = Number.isFinite(ctx.percent) ? ctx.percent : 0;
  $('context-pct').textContent = `${Math.round(pct)}%`;

  const offset = GAUGE_CIRCUMFERENCE * (1 - Math.min(100, Math.max(0, pct)) / 100);
  const arc = $('context-gauge-arc');
  arc.setAttribute('stroke-dashoffset', String(offset.toFixed(2)));

  const bar = $('context-bar');
  bar.style.width = `${Math.min(100, Math.max(0, pct))}%`;
  bar.classList.remove('warn', 'danger');
  if (pct >= 85) {
    bar.classList.add('danger');
    arc.style.stroke = 'var(--w40k-danger)';
  } else if (pct >= 65) {
    bar.classList.add('warn');
    arc.style.stroke = 'var(--w40k-warn)';
  } else {
    arc.style.stroke = 'var(--w40k-accent)';
  }

  $('context-cache').textContent = `${ctx.cacheHitRate ?? 0}%`;
  const squadCount = Number(subagents?.activeCount) || 0;
  const sessionsEl = $('context-sessions');
  if (squadCount > 0) {
    sessionsEl.textContent = subagents?.isSwarm ? `${squadCount} swarm active` : `${squadCount} squad active`;
    sessionsEl.classList.add('squad-live');
  } else {
    sessionsEl.textContent = `${activeSessionsCount ?? 0} active`;
    sessionsEl.classList.remove('squad-live');
  }

  const totals = ctx.totals || {};
  $('tok-input').textContent = (totals.inputTokens ?? 0).toLocaleString();
  $('tok-cache').textContent = (totals.cacheReadTokens ?? 0).toLocaleString();
  $('tok-output').textContent = (totals.outputTokens ?? 0).toLocaleString();
  $('tok-session-cache').textContent = `${ctx.sessionCacheHitRate ?? 0}%`;
  $('tok-steps').textContent = (totals.stepCount ?? 0).toLocaleString();
}

function renderQuota(quota, boundProvider) {
  const card = $('quota-card');
  const visible = snapshot?.settings?.showQuotaCard !== false;
  card.hidden = !visible;
  if (!visible) return;

  const provider = selectedQuotaProvider || boundProvider || 'gemini';
  $('quota-tab-gemini').setAttribute('aria-pressed', String(provider === 'gemini'));
  $('quota-tab-claude').setAttribute('aria-pressed', String(provider === 'claude'));

  const list = $('quota-list');
  if (!quota?.available || !Array.isArray(quota.groups) || quota.groups.length === 0) {
    list.innerHTML = '<p class="quota-empty">Awaiting telemetry from <code>agy usage</code>…</p>';
    return;
  }

  const group = quota.groups.find((g) => g.id === provider) || quota.groups[0];
  if (!group || !group.buckets?.length) {
    list.innerHTML = '<p class="quota-empty">No quota buckets reported for this provider.</p>';
    return;
  }

  list.innerHTML = group.buckets.map((bucket) => {
    const pct = Number.isFinite(bucket.percentage) ? bucket.percentage : 0;
    const tone = pct < 20 ? 'is-danger' : pct < 45 ? 'is-warn' : 'is-ok';
    const segs = Array.from({ length: 10 }, (_, idx) => {
      const segMin = idx * 10;
      const fill = Math.max(0, Math.min(100, (pct - segMin) * 10));
      return `<span class="quota-seg"><span class="quota-seg-fill" style="display:block;width:${fill}%"></span></span>`;
    }).join('');
    const resetText = bucket.countdown ? `Resets in ${bucket.countdown}` : 'Standing reserve';
    return `
      <div class="quota-row ${tone}">
        <div class="quota-row-top">
          <span class="quota-label">${bucket.label}</span>
          <span class="quota-pct">${pct}%</span>
        </div>
        <div class="quota-segments" aria-hidden="true">${segs}</div>
        <div class="quota-row-meta">
          <span>${resetText}</span>
          <span>${pct < 20 ? 'Low reserve' : pct < 45 ? 'Conserve' : 'Nominal'}</span>
        </div>
      </div>
    `;
  }).join('');
}

function syncSettingsControls(settings) {
  document.documentElement.classList.toggle('ignore-reduced-motion', Boolean(settings.ignoreReducedMotion));
  $('pref-factionMode').value = settings.factionMode === 'warp' ? 'imperium' : settings.factionMode;
  $('pref-quotaProvider').value = settings.quotaProvider;
  const durSelect = $('pref-bubbleDuration');
  if (durSelect) durSelect.value = String(bubbleDurationMs);
  $('pref-showBubble').checked = Boolean(settings.showBubble);
  $('pref-quietBubbles').checked = Boolean(settings.quietBubbles);
  $('pref-sfxEnabled').checked = Boolean(settings.sfxEnabled);
  $('pref-showContextCard').checked = Boolean(settings.showContextCard);
  $('pref-showQuotaCard').checked = Boolean(settings.showQuotaCard);
  $('pref-ignoreReducedMotion').checked = Boolean(settings.ignoreReducedMotion);
  $('blessing-counter').textContent = `✦ ${settings.blessingCount ?? 0}`;
  $('meta-blessings').textContent = String(settings.blessingCount ?? 0);
  $('meta-mode').textContent = settings.autoMode ? 'Auto' : `Pinned: ${STATE_LABELS[settings.pinnedAction] || settings.pinnedAction}`;
  $('pin-status').textContent = settings.autoMode ? 'Auto' : 'Pinned';
  $('action-auto-btn').setAttribute('aria-pressed', String(settings.autoMode));

  document.querySelectorAll('[data-action]').forEach((btn) => {
    btn.setAttribute('aria-pressed', String(!settings.autoMode && settings.pinnedAction === btn.dataset.action));
  });
}

function render(nextSnapshot, { forceBubble = false, skipBubble = false } = {}) {
  if (!nextSnapshot) return;
  snapshot = nextSnapshot;

  applyFaction(snapshot.settings?.factionMode || 'auto');
  syncSettingsControls(snapshot.settings || {});

  const state = effectiveDisplayState(snapshot);
  const pill = $('state-pill');
  pill.dataset.state = state;
  $('state-pill-label').textContent = STATE_LABELS[state] || state;

  const toolName = snapshot.hook?.tool;
  const activityBase = ACTIVITY_LABELS[state] || 'Standing Vigil';
  $('activity-label').textContent = toolName && ['coding', 'reading', 'searching', 'running', 'error'].includes(state)
    ? `${activityBase} · ${toolName}`
    : activityBase;

  const isBusy = ['thinking', 'coding', 'reading', 'searching', 'running', 'attack'].includes(state);
  $('stage-btn').title = isBusy ? 'Busy — click to poke' : 'Click to anoint with sacred unguents';

  const subagents = getEffectiveSubagents(snapshot);
  const subagentCount = Number(subagents?.activeCount) || 0;
  updateSprite(activeFaction, state, subagentCount, subagents?.active);
  renderSquad(subagents);
  renderContext(snapshot.context, snapshot.activeSessionsCount, subagents);
  renderQuota(snapshot.quota, snapshot.boundProvider);

  // Event-driven bubbles & SFX
  if (nextSnapshot.sfxCue && nextSnapshot.reactionToken && nextSnapshot.reactionToken !== lastSfxReactionToken) {
    lastSfxReactionToken = nextSnapshot.reactionToken;
    playCue(nextSnapshot.sfxCue, activeFaction, Boolean(snapshot.settings?.sfxEnabled));
  } else if (lastStateForSfx !== null && state !== lastStateForSfx && (state === 'done' || state === 'error')) {
    playCue(state, activeFaction, Boolean(snapshot.settings?.sfxEnabled));
  }
  lastStateForSfx = state;

  const previousState = lastShownState;
  lastShownState = state;
  const returningFromReaction = state === 'idle' && ['blessed', 'poked', 'attack'].includes(previousState);

  if (!skipBubble && (forceBubble || lastEventSeq === -1 || nextSnapshot.eventSeq !== lastEventSeq)) {
    const firstLoad = lastEventSeq === -1;
    lastEventSeq = nextSnapshot.eventSeq;
    const isPriority = state === 'error' || state === 'done';
    const isReaction = state === 'blessed' || state === 'poked' || state === 'attack';
    if (forceBubble || (!returningFromReaction && (firstLoad || isPriority || state !== previousState))) {
      const quote = pickQuote(activeFaction, state, lastQuoteText);
      lastQuoteText = quote;
      if (forceBubble || !firstLoad || snapshot.settings?.showBubble) {
        showBubble(quote, {
          force: forceBubble,
          priority: isPriority,
          pinMs: (forceBubble || isPriority || isReaction) ? REACTION_PIN_MS : 0
        });
      }
    }
  }
}

async function pollState() {
  if (document.hidden) return;
  try {
    const convId = resolveConversationId();
    const qs = convId ? `?conversationId=${encodeURIComponent(convId)}` : '';
    const data = await apiFetch(`/api/state${qs}`);
    render(data);
  } catch (err) {
    $('activity-label').textContent = 'Vox link reconnecting…';
  }
}

async function sendAction(action, forceBubble = false) {
  try {
    const data = await apiFetch('/api/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, conversationId: resolveConversationId() })
    });
    render(data, { forceBubble });
  } catch {}
}

async function updateSettings(patch) {
  try {
    const data = await apiFetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...patch, conversationId: resolveConversationId() })
    });
    render(data);
  } catch {}
}

// Event bindings
$('stage-btn').addEventListener('click', () => {
  void sendAction('interact', true);
});

const strikeBtn = $('strike-btn');
if (strikeBtn) {
  strikeBtn.addEventListener('click', () => {
    triggerLocalAttack();
  });
}

const bubbleEl = $('vox-bubble');
if (bubbleEl) {
  bubbleEl.addEventListener('mouseenter', () => {
    bubbleHovering = true;
    clearTimeout(bubbleTimer);
  });
  bubbleEl.addEventListener('mouseleave', () => {
    bubbleHovering = false;
    if (!bubbleEl.hidden && bubbleDurationMs > 0) {
      scheduleBubbleHide(Math.max(6000, bubbleDurationMs - (Date.now() - bubbleShownAt)));
    }
  });
  bubbleEl.addEventListener('click', () => {
    const quote = pickQuote(activeFaction, effectiveDisplayState(snapshot), lastQuoteText);
    lastQuoteText = quote;
    showBubble(quote, { force: true, pinMs: REACTION_PIN_MS });
  });
}

document.querySelectorAll('[data-faction-choice]').forEach((btn) => {
  btn.addEventListener('click', () => {
    playCue('click', activeFaction, Boolean(snapshot?.settings?.sfxEnabled));
    void updateSettings({ factionMode: btn.dataset.factionChoice });
    setTimeout(() => {
      const q = pickQuote(activeFaction, effectiveDisplayState(snapshot), lastQuoteText);
      lastQuoteText = q;
      showBubble(q, { force: true, pinMs: REACTION_PIN_MS });
    }, 120);
  });
});

$('action-auto-btn').addEventListener('click', () => {
  previewSquadActive = false;
  const prevBtn = $('preview-squad-btn');
  if (prevBtn) prevBtn.setAttribute('aria-pressed', 'false');
  void sendAction('auto', false);
  $('actions-popover').hidePopover?.();
});

const previewSquadBtn = $('preview-squad-btn');
if (previewSquadBtn) {
  previewSquadBtn.addEventListener('click', () => {
    previewSquadActive = !previewSquadActive;
    previewSquadBtn.setAttribute('aria-pressed', String(previewSquadActive));
    playCue('click', activeFaction, Boolean(snapshot?.settings?.sfxEnabled));
    if (snapshot) {
      render(snapshot, { skipBubble: true });
    } else {
      const subagents = getEffectiveSubagents(null);
      updateSprite(activeFaction, 'idle', subagents.activeCount, subagents.active);
      renderSquad(subagents);
    }
    if (previewSquadActive) {
      const q = pickQuote(activeFaction, 'squad', lastQuoteText);
      lastQuoteText = q;
      showBubble(q, { force: true, pinMs: REACTION_PIN_MS });
    }
    $('actions-popover').hidePopover?.();
  });
}

document.querySelectorAll('[data-action]').forEach((btn) => {
  btn.addEventListener('click', () => {
    void sendAction(btn.dataset.action, true);
    $('actions-popover').hidePopover?.();
  });
});

$('settings-btn').addEventListener('click', () => {
  $('settings-dialog').showModal();
});

$('pref-factionMode').addEventListener('change', (e) => {
  void updateSettings({ factionMode: e.target.value });
});
$('pref-quotaProvider').addEventListener('change', (e) => {
  selectedQuotaProvider = null;
  void updateSettings({ quotaProvider: e.target.value });
});
const bubbleDurEl = $('pref-bubbleDuration');
if (bubbleDurEl) {
  bubbleDurEl.addEventListener('change', (e) => {
    const val = Number(e.target.value);
    bubbleDurationMs = Number.isFinite(val) ? val : DEFAULT_BUBBLE_DURATION_MS;
    try { localStorage.setItem('w40k_bubble_duration', String(bubbleDurationMs)); } catch {}
    if (!$('vox-bubble').hidden) {
      scheduleBubbleHide(bubbleDurationMs);
    }
  });
}
for (const key of ['showBubble', 'quietBubbles', 'sfxEnabled', 'showContextCard', 'showQuotaCard', 'ignoreReducedMotion']) {
  $(`pref-${key}`).addEventListener('change', (e) => {
    void updateSettings({ [key]: e.target.checked });
  });
}

$('quota-tab-gemini').addEventListener('click', () => {
  selectedQuotaProvider = 'gemini';
  renderQuota(snapshot?.quota, 'gemini');
});
$('quota-tab-claude').addEventListener('click', () => {
  selectedQuotaProvider = 'claude';
  renderQuota(snapshot?.quota, 'claude');
});

$('quota-refresh-btn').addEventListener('click', async () => {
  const btn = $('quota-refresh-btn');
  btn.classList.add('spinning');
  try {
    const data = await apiFetch('/api/quota/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: resolveConversationId() })
    });
    render(data);
  } catch {}
  btn.classList.remove('spinning');
});

// React live to Antigravity host theme changes
window.addEventListener('message', (event) => {
  if (event.data?.type === 'theme-change') {
    setTimeout(() => applyFaction(snapshot?.settings?.factionMode || 'auto'), 20);
  }
});

const styleObserver = new MutationObserver(() => {
  if ((snapshot?.settings?.factionMode || 'auto') === 'auto') {
    applyFaction('auto');
  }
});
styleObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopWeaponAnimator();
  } else {
    if (snapshot) syncWeaponAnimator(activeFaction, effectiveDisplayState(snapshot));
    void pollState();
  }
});

window.addEventListener('error', (event) => {
  const label = $('activity-label');
  if (label && event?.message) {
    label.textContent = `Vox fault: ${event.message}`;
  }
});

preloadSprites();
applyFaction('auto');
updateSprite(activeFaction, 'idle');
void pollState();
setInterval(pollState, POLL_INTERVAL_MS);
})();
