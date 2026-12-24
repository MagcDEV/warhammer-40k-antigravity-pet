import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { parseQuotaPayload, isLowQuota } from '../scripts/quota-client.mjs';
import { parseTranscriptText, readConversationContext } from '../scripts/context-reader.mjs';
import { readHookState } from '../scripts/state-store.mjs';
import { installPlugin } from '../scripts/install.mjs';

const require = createRequire(import.meta.url);
const { renderCompanionMarkup, renderSquadSkulls, SPRITE_DATA, SKULL_SPRITES, COMPANIONS, WEAPON_FRAMES, getAvatar, getWeaponFrames } = require('../sidecars/warhammer_40k_companion/sprites.js');
const { pickQuote } = require('../sidecars/warhammer_40k_companion/quotes.js');

const pluginRoot = fileURLToPath(new URL('..', import.meta.url));
const runHookScript = join(pluginRoot, 'scripts', 'run-hook.sh');
const sidecarMain = join(pluginRoot, 'sidecars', 'warhammer_40k_companion', 'main.mjs');
const registerLoader = join(homedir(), '.gemini', 'antigravity', 'lib', 'node_modules', 'sidecar_sdk', 'register_loader.js');

function runHook(payload, dataDir) {
  return new Promise((resolve, reject) => {
    const child = execFile(runHookScript, [], {
      env: { ...process.env, W40K_COMPANION_DATA_DIR: dataDir },
      timeout: 5000
    }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(`Hook failed: ${err.message}\nstderr: ${stderr}`));
        return;
      }
      resolve({ stdout: stdout.trim(), stderr });
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
}

test('hook-bridge processes all 6 events with strict protojson stdout', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'w40k-hook-test-'));
  const convId = '11111111-2222-3333-4444-555555555555';
  const statePath = join(dataDir, 'state.json');

  try {
    let res = await runHook({ hookEventName: 'SessionStart', conversationId: convId }, dataDir);
    assert.deepEqual(JSON.parse(res.stdout), {});
    assert.equal(readHookState(statePath).sessions[convId].state, 'done');

    res = await runHook({ hookEventName: 'PreInvocation', conversationId: convId, modelName: 'gemini-4-neon-high' }, dataDir);
    assert.deepEqual(JSON.parse(res.stdout), {});
    assert.equal(readHookState(statePath).sessions[convId].state, 'thinking');

    res = await runHook({
      hookEventName: 'PreToolUse',
      conversationId: convId,
      toolCall: { name: 'default_api:edit_file', args: { Path: '/tmp/a.js' } }
    }, dataDir);
    assert.deepEqual(JSON.parse(res.stdout), { decision: 'allow' });
    assert.equal(readHookState(statePath).sessions[convId].state, 'coding');
    assert.equal(readHookState(statePath).sessions[convId].tool, 'edit_file');

    res = await runHook({
      hookEventName: 'PostToolUse',
      conversationId: convId,
      toolCall: { name: 'edit_file' }
    }, dataDir);
    assert.deepEqual(JSON.parse(res.stdout), {});
    assert.equal(readHookState(statePath).sessions[convId].turnToolCount, 1);

    res = await runHook({
      hookEventName: 'PostToolUse',
      conversationId: convId,
      toolCall: { name: 'run_command' },
      error: 'exit status 1'
    }, dataDir);
    assert.deepEqual(JSON.parse(res.stdout), {});
    assert.equal(readHookState(statePath).sessions[convId].state, 'error');

    res = await runHook({ hookEventName: 'PostInvocation', conversationId: convId }, dataDir);
    assert.deepEqual(JSON.parse(res.stdout), {});
    assert.equal(readHookState(statePath).sessions[convId].state, 'error');

    res = await runHook({ hookEventName: 'Stop', conversationId: convId, terminationReason: 'NO_TOOL_CALL' }, dataDir);
    assert.deepEqual(JSON.parse(res.stdout), {});
    const afterStop = readHookState(statePath);
    assert.equal(afterStop.sessions[convId].state, 'done');
    assert.equal(afterStop.sessions[convId].turnId, null);
    assert.ok(afterStop.lastStopEvent?.id);

    const childId = '99999999-8888-7777-6666-555555555555';
    res = await runHook({
      hookEventName: 'PreToolUse',
      conversationId: convId,
      toolCall: { name: 'invoke_subagent', args: { Role: '"Scout Brother"', TypeName: '"research"' } }
    }, dataDir);
    assert.deepEqual(JSON.parse(res.stdout), { decision: 'allow' });
    assert.equal(readHookState(statePath).sessions[convId].pendingSubagent.role, 'Scout Brother');

    res = await runHook({
      hookEventName: 'PreToolUse',
      conversationId: childId,
      parentConversationId: convId,
      rootConversationId: convId,
      isSubagent: true,
      toolCall: { name: 'search_web' }
    }, dataDir);
    assert.deepEqual(JSON.parse(res.stdout), { decision: 'allow' });
    const childSess = readHookState(statePath).sessions[childId];
    assert.equal(childSess.isSubagent, true);
    assert.equal(childSess.parentConversationId, convId);
    assert.equal(childSess.tool, 'search_web');

    res = await runHook({
      hookEventName: 'PreToolUse',
      conversationId: convId,
      toolCall: { name: 'swarm', args: { action: '"add"', name: '"voice-backend"' } }
    }, dataDir);
    assert.deepEqual(JSON.parse(res.stdout), { decision: 'allow' });
    assert.equal(readHookState(statePath).sessions[convId].pendingSubagent.role, 'voice-backend');
    assert.equal(readHookState(statePath).sessions[convId].pendingSubagent.isSwarm, true);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('quota-client parses agy usage payload and detects low quota', () => {
  const now = Date.parse('2026-12-22T16:30:00Z');
  const sample = {
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { id: 'gemini-5h', window: '5h', remaining_fraction: 0.96, reset_time: '2026-12-22T19:00:00Z' },
              { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.82, reset_time: '2026-12-26T21:55:40Z' }
            ]
          },
          {
            name: 'Claude and GPT models',
            buckets: [
              { id: '3p-weekly', window: 'weekly', remaining_fraction: 0.14, reset_time: '2026-12-25T10:00:00Z' },
              { id: '3p-5h', window: '5h', remaining_fraction: 0.5 }
            ]
          }
        ]
      }
    }
  };

  const parsed = parseQuotaPayload(sample, now);
  assert.equal(parsed.available, true);
  assert.equal(parsed.groups.length, 2);
  assert.equal(parsed.groups[0].id, 'gemini');
  assert.equal(parsed.groups[0].buckets[0].key, 'weekly');
  assert.equal(parsed.groups[0].buckets[0].percentage, 82);
  assert.equal(parsed.groups[0].buckets[0].countdown, '4d 5h');
  assert.equal(parsed.groups[0].buckets[1].countdown, '2h 30m');

  assert.equal(isLowQuota(parsed, 'gemini'), false);
  assert.equal(isLowQuota(parsed, 'claude'), true);
});

test('context-reader parses transcript JSONL metrics accurately', () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'w40k-ctx-test-'));
  const convId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const logDir = join(tmpHome, '.gemini', 'antigravity', 'brain', convId, '.system_generated', 'logs');
  mkdirSync(logDir, { recursive: true });
  const lines = [
    JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: 'hi' }),
    JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', input_tokens: 20000, cache_read_tokens: 80000, output_tokens: 500 }),
    JSON.stringify({ step_index: 2, type: 'PLANNER_RESPONSE', model: 'claude-opus-5-5-high', input_tokens: 10000, cache_read_tokens: 40000, output_tokens: 300 }),
    '{incomplete trailing json'
  ].join('\n');
  writeFileSync(join(logDir, 'transcript.jsonl'), lines, 'utf8');

  try {
    const direct = parseTranscriptText(lines);
    assert.equal(direct.available, true);
    assert.equal(direct.modelLabel, 'Claude Opus 5.5');
    assert.equal(direct.provider, 'claude');
    assert.equal(direct.contextUsed, 50000);
    assert.equal(direct.contextLimit, 200000);
    assert.equal(direct.percent, 25);
    assert.equal(direct.cacheHitRate, 80);
    assert.equal(direct.totals.outputTokens, 800);
    assert.equal(direct.totals.stepCount, 3);

    const viaFile = readConversationContext(convId, { home: tmpHome });
    assert.equal(viaFile.contextUsed, 50000);
    assert.equal(viaFile.conversationId, convId);
  } finally {
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('context-reader detects Orchestrator dual-model mode and spawned subagents', () => {
  const childId = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';
  const orchLines = [
    JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', input_tokens: 15000, cache_read_tokens: 0, output_tokens: 200 }),
    JSON.stringify({
      step_index: 2,
      type: 'PLANNER_RESPONSE',
      model: 'gemini-helium-high',
      input_tokens: 18000,
      cache_read_tokens: 12000,
      output_tokens: 300,
      tool_calls: [{ name: 'invoke_subagent', args: { Role: '"Codebase Scout"', TypeName: '"research"', Model: '"flash"' } }]
    }),
    JSON.stringify({
      step_index: 3,
      type: 'GENERIC',
      content: `Created the following subagent:\n{\n  "conversationId": "${childId}"\n}`
    })
  ].join('\n');
  const parsedExec = parseTranscriptText(orchLines);
  assert.equal(parsedExec.isOrchestrator, true);
  assert.equal(parsedExec.modelLabel, 'Orchestrator (Neon)');
  assert.equal(parsedExec.activePhase, 'Executing');
  assert.equal(parsedExec.activePhaseModel, 'Gemini Helium');
  assert.equal(parsedExec.spawnedSubagents[childId].role, 'Codebase Scout');
  assert.equal(parsedExec.spawnedSubagents[childId].completed, false);

  const planLines = orchLines + '\n' + JSON.stringify({
    step_index: 4,
    type: 'PLANNER_RESPONSE',
    model: 'gemini-4-neon-high',
    input_tokens: 20000,
    cache_read_tokens: 10000,
    output_tokens: 150
  });
  const parsedPlan = parseTranscriptText(planLines);
  assert.equal(parsedPlan.modelLabel, 'Orchestrator (Neon)');
  assert.equal(parsedPlan.activePhase, 'Planning');
  assert.equal(parsedPlan.activePhaseModel, 'Gemini 4 Neon');
});

test('context-reader detects native Antigravity Swarm workers and subagent descriptors without hooks', () => {
  const tmpHome = mkdtempSync(join(tmpdir(), 'w40k-swarm-test-'));
  const coordId = 'dddddddd-1111-2222-3333-444444444444';
  const w1 = 'eeeeeeee-1111-2222-3333-444444444441';
  const w2 = 'eeeeeeee-1111-2222-3333-444444444442';
  const killedId = 'eeeeeeee-1111-2222-3333-444444444443';
  const subId = 'ffffffff-1111-2222-3333-444444444444';

  const brainDir = join(tmpHome, '.gemini', 'antigravity', 'brain');
  mkdirSync(join(brainDir, coordId, '.system_generated', 'logs'), { recursive: true });
  mkdirSync(join(brainDir, coordId, '.system_generated', 'swarm'), { recursive: true });
  mkdirSync(join(brainDir, coordId, '.system_generated', 'subagents'), { recursive: true });
  mkdirSync(join(brainDir, w1, '.system_generated', 'logs'), { recursive: true });
  mkdirSync(join(brainDir, w2, '.system_generated', 'logs'), { recursive: true });
  mkdirSync(join(brainDir, subId, '.system_generated', 'logs'), { recursive: true });

  writeFileSync(join(brainDir, coordId, '.system_generated', 'logs', 'transcript.jsonl'), [
    JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', input_tokens: 10000, cache_read_tokens: 5000, output_tokens: 100 })
  ].join('\n'), 'utf8');

  writeFileSync(join(brainDir, coordId, '.system_generated', 'swarm', 'members.json'), JSON.stringify({
    title: 'Test Swarm',
    members: {
      coordinator: { conversation_id: coordId, role: 'coordinator', phase: 'RUNNING', wake_mode: 'mentions', killed: false, model: 'gemini-4-neon-high' },
      'actions-backend': { conversation_id: w1, role: 'worker', phase: 'RUNNING', wake_mode: 'working', killed: false, model: 'gemini-4-neon-high' },
      'actions-frontend': { conversation_id: w2, role: 'worker', phase: 'RUNNING', wake_mode: 'mentions', killed: false, model: 'gemini-4-neon-high' },
      'old-worker': { conversation_id: killedId, role: 'worker', phase: 'KILLED', wake_mode: 'working', killed: true, model: 'gemini-4-neon-high' }
    }
  }), 'utf8');

  writeFileSync(join(brainDir, w1, '.system_generated', 'logs', 'transcript.jsonl'), [
    JSON.stringify({ step_index: 0, type: 'SYSTEM_MESSAGE', content: `[Message] sender=${coordId} content=You have just started. Your assignment (recorded on the board as #1 for @actions-backend):` }),
    JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', model: 'gemini-4-neon-high', tool_calls: [{ name: 'edit_file' }] })
  ].join('\n'), 'utf8');

  writeFileSync(join(brainDir, w2, '.system_generated', 'logs', 'transcript.jsonl'), [
    JSON.stringify({ step_index: 0, type: 'SYSTEM_MESSAGE', content: `[Message] sender=${coordId} content=You have just started. Your assignment (recorded on the board as #2 for @actions-frontend):` }),
    JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', model: 'gemini-4-neon-high', tool_calls: [{ name: 'swarm_wait' }] })
  ].join('\n'), 'utf8');

  writeFileSync(join(brainDir, coordId, '.system_generated', 'subagents', `${subId}.json`), JSON.stringify({
    conversationId: subId,
    subagentDescriptor: { typeName: 'research', role: 'Codebase Scout' },
    state: 'SUBAGENT_STATE_ALIVE'
  }), 'utf8');
  writeFileSync(join(brainDir, subId, '.system_generated', 'logs', 'transcript.jsonl'), JSON.stringify({
    step_index: 1, type: 'PLANNER_RESPONSE', status: 'RUNNING', model: 'gemini-4-neon-high', tool_calls: [{ name: 'search_web' }]
  }) + '\n', 'utf8');

  try {
    const coordCtx = readConversationContext(coordId, { home: tmpHome });
    assert.equal(coordCtx.isSwarm, true);
    assert.equal(coordCtx.swarmTitle, 'Test Swarm');
    assert.equal(coordCtx.swarmMembers.length, 2);
    assert.equal(coordCtx.swarmMembers[0].role, 'actions-backend');
    assert.equal(coordCtx.swarmMembers[0].working, true);
    assert.equal(coordCtx.swarmMembers[0].tool, 'edit_file');
    assert.equal(coordCtx.swarmMembers[0].state, 'coding');
    assert.equal(coordCtx.swarmMembers[1].role, 'actions-frontend');
    assert.equal(coordCtx.swarmMembers[1].state, 'waiting');
    assert.equal(coordCtx.liveSubagents.length, 1);
    assert.equal(coordCtx.liveSubagents[0].role, 'Codebase Scout');
    assert.equal(coordCtx.liveSubagents[0].tool, 'search_web');

    // Viewing a worker tab also resolves its fellow swarm members via coordinator
    const workerCtx = readConversationContext(w1, { home: tmpHome });
    assert.equal(workerCtx.isSwarm, true);
    assert.equal(workerCtx.swarmMembers.length, 1);
    assert.equal(workerCtx.swarmMembers[0].role, 'actions-frontend');
  } finally {
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('chibi sprites, avatars, weapon frames, Servo-Skulls, and dual-layer markup cover all 3 characters', () => {
  const states = ['idle', 'thinking', 'coding', 'reading', 'searching', 'running', 'done', 'error', 'sleeping', 'blessed', 'poked', 'low_quota'];
  assert.deepEqual(Object.keys(COMPANIONS).sort(), ['custodes', 'imperium', 'mechanicus']);
  assert.deepEqual(WEAPON_FRAMES, ['weapon_1', 'weapon_2', 'weapon_3', 'weapon_4']);
  assert.deepEqual(Object.keys(SKULL_SPRITES).sort(), ['auspex', 'relic', 'scribe', 'vox']);
  for (const skullKey of Object.keys(SKULL_SPRITES)) {
    assert.ok(SKULL_SPRITES[skullKey].startsWith('data:image/webp;base64,'), `Missing WebP Servo-Skull sprite for ${skullKey}`);
  }
  const squadHtml = renderSquadSkulls(4, 'mechanicus', [
    { role: 'Auspex Scout', state: 'searching', tool: 'search_web' },
    { role: 'Scribe Magos', state: 'coding', tool: 'edit_file' },
    { role: 'Vox Operator', state: 'running', tool: 'run_command' },
    { role: 'Relic Sentinel', state: 'thinking', tool: 'review' }
  ]);
  assert.ok(squadHtml.includes('skull-auspex') && squadHtml.includes('skull-scribe') && squadHtml.includes('skull-vox') && squadHtml.includes('skull-relic'));
  assert.ok(squadHtml.includes('data:image/webp;base64,'), 'Servo-Skulls must render embedded WebP artwork');
  assert.ok(squadHtml.includes('skull-reticle') && squadHtml.includes('skull-scan-cone'));

  for (const faction of Object.keys(COMPANIONS)) {
    const avatar = getAvatar(faction);
    assert.ok(avatar.startsWith('data:image/webp;base64,'), `Missing WebP avatar for ${faction}`);
    const wFrames = getWeaponFrames(faction);
    assert.equal(wFrames.length, 4, `Expected 4 weapon frames for ${faction}`);
    for (const uri of wFrames) {
      assert.ok(uri.startsWith('data:image/webp;base64,'), `Invalid weapon WebP for ${faction}`);
    }
    const attackQuote = pickQuote(faction, 'attack');
    assert.ok(typeof attackQuote === 'string' && attackQuote.length > 5, `Missing attack quote for ${faction}`);
    const squadQuote = pickQuote(faction, 'squad');
    assert.ok(typeof squadQuote === 'string' && squadQuote.length > 5, `Missing squad quote for ${faction}`);
    for (const state of states) {
      assert.ok(SPRITE_DATA[faction][state].startsWith('data:image/webp;base64,'), `Missing WebP sprite for ${faction}/${state}`);
      const markup = renderCompanionMarkup(faction, state);
      assert.ok(markup.includes('data-layer="a"') && markup.includes('data-layer="b"'), `Missing dual crossfade layers for ${faction}/${state}`);
      assert.ok(markup.includes('data:image/webp;base64,'));
      const quote = pickQuote(faction, state);
      assert.ok(typeof quote === 'string' && quote.length > 5);
    }
  }
});

test('frontend uses classic scripts and namespaced --w40k-* CSS variables', () => {
  const uiDir = join(pluginRoot, 'sidecars', 'warhammer_40k_companion');
  const html = readFileSync(join(uiDir, 'index.html'), 'utf8');
  assert.ok(!html.includes('type="module"'), 'index.html must not use type="module"');
  for (const scriptName of ['sprites.js', 'quotes.js', 'sfx.js', 'app.js']) {
    assert.ok(html.includes(`<script src="/${scriptName}"></script>`), `index.html missing classic script ${scriptName}`);
    const source = readFileSync(join(uiDir, scriptName), 'utf8');
    assert.ok(!/^\s*(?:import|export)\s/m.test(source), `${scriptName} must not contain top-level import/export statements`);
  }
  const css = readFileSync(join(uiDir, 'styles.css'), 'utf8');
  assert.ok(!/--(?:muted|accent|bg|fg|surface|danger|ok|warn|line|radius)\s*:/.test(css), 'styles.css must namespace custom properties with --w40k-*');
});

test('install.mjs copies complete plugin bundle into target directory', () => {
  const targetDir = mkdtempSync(join(tmpdir(), 'w40k-install-test-'));
  try {
    installPlugin({ sourceDir: pluginRoot, targetDir, platform: 'linux' });
    for (const rel of ['plugin.json', 'hooks.json', 'package.json', 'assets/logo.svg', 'scripts/run-hook.sh', 'sidecars/warhammer_40k_companion/main.mjs', 'sidecars/warhammer_40k_companion/sprites.js']) {
      assert.ok(existsSync(join(targetDir, rel)), `Installed bundle missing ${rel}`);
    }
  } finally {
    rmSync(targetDir, { recursive: true, force: true });
  }
});

test('sidecar HTTP server serves UI assets and enforces token auth on POST', { skip: !existsSync(registerLoader) }, async () => {
  const port = await getFreePort();
  const dataDir = mkdtempSync(join(tmpdir(), 'w40k-sidecar-test-'));
  const token = 'test-sidecar-token-123';
  const baseUrl = `http://127.0.0.1:${port}`;

  const child = spawn(process.execPath, ['--import', registerLoader, sidecarMain], {
    env: {
      ...process.env,
      ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:1',
      ANTIGRAVITY_CSRF_TOKEN: 'dummy-csrf',
      ANTIGRAVITY_SIDECAR_WEB_PORT: String(port),
      ANTIGRAVITY_SIDECAR_UI_TOKEN: token,
      W40K_COMPANION_DATA_DIR: dataDir,
      W40K_AGY_BIN: '/nonexistent/agy'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Sidecar startup timeout')), 6000);
      let out = '';
      child.stdout.on('data', (chunk) => {
        out += chunk.toString();
        if (out.includes('[sidecar] listening')) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.stderr.on('data', (chunk) => {
        out += chunk.toString();
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Sidecar exited early (${code}): ${out}`));
      });
    });

    for (const route of ['/', '/index.html', '/styles.css', '/app.js', '/sprites.js', '/quotes.js', '/sfx.js', '/logo.svg', '/preload.js', '/api/state']) {
      const res = await fetch(`${baseUrl}${route}`);
      assert.equal(res.status, 200, `GET ${route} returned ${res.status}`);
    }

    const unauth = await fetch(`${baseUrl}/api/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'interact' })
    });
    assert.equal(unauth.status, 401);

    const interact = await fetch(`${baseUrl}/api/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': token },
      body: JSON.stringify({ action: 'interact' })
    });
    assert.equal(interact.status, 200);
    const interactData = await interact.json();
    assert.equal(interactData.state, 'blessed');
    assert.equal(interactData.settings.blessingCount, 1);
    assert.equal(interactData.sfxCue, 'blessed');

    const pin = await fetch(`${baseUrl}/api/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': token },
      body: JSON.stringify({ action: 'coding' })
    });
    assert.equal(pin.status, 200);
    const pinData = await pin.json();
    assert.equal(pinData.state, 'coding');
    assert.equal(pinData.settings.autoMode, false);
    assert.equal(pinData.settings.pinnedAction, 'coding');

    const upd = await fetch(`${baseUrl}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': token },
      body: JSON.stringify({ factionMode: 'mechanicus', sfxEnabled: false })
    });
    assert.equal(upd.status, 200);
    const updData = await upd.json();
    assert.equal(updData.settings.factionMode, 'mechanicus');
    assert.equal(updData.settings.sfxEnabled, false);

    assert.ok(readFileSync(join(dataDir, 'node-path'), 'utf8').trim().length > 0);

    const parentId = '11111111-1111-1111-1111-111111111111';
    const childId = '22222222-2222-2222-2222-222222222222';
    const now = Date.now();
    writeFileSync(join(dataDir, 'state.json'), JSON.stringify({
      sessions: {
        [parentId]: { conversationId: parentId, state: 'thinking', workState: 'thinking', turnId: 't1', updatedAt: now },
        [childId]: { conversationId: childId, parentConversationId: parentId, rootConversationId: parentId, isSubagent: true, state: 'searching', workState: 'searching', tool: 'search_web', turnId: 't2', updatedAt: now }
      },
      latestConversationId: parentId,
      lastStopEvent: null
    }), 'utf8');
    const sqRes = await fetch(`${baseUrl}/api/state?conversationId=${parentId}`);
    assert.equal(sqRes.status, 200);
    const sqData = await sqRes.json();
    assert.equal(sqData.subagents.activeCount, 1);
    assert.equal(sqData.subagents.active[0].tool, 'search_web');
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
    rmSync(dataDir, { recursive: true, force: true });
  }
});
