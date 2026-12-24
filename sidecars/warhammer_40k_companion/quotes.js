(function (root) {
'use strict';

const STATE_LABELS = {
  idle: 'Vigil',
  thinking: 'Pondering',
  coding: 'Forging',
  reading: 'Codex',
  searching: 'Auspex',
  running: 'Crusade!',
  done: 'Victory!',
  error: 'Heresy!',
  sleeping: 'Stasis',
  blessed: 'Honored',
  poked: 'Hmph!',
  low_quota: 'Low Fuel',
  attack: 'Engaged!'
};

const ACTIVITY_LABELS = {
  idle: 'Auto · Standing Vigil',
  thinking: 'Auto · Thinking',
  coding: 'Auto · Editing Files',
  reading: 'Auto · Reading Codex',
  searching: 'Auto · Auspex Sweep',
  running: 'Auto · Running Command',
  done: 'Auto · Mission Complete',
  error: 'Auto · Error Detected',
  sleeping: 'Auto · Resting',
  blessed: 'Anointed & Blessed',
  poked: 'Armor Poked!',
  low_quota: 'Reserves Below 20%',
  attack: 'Weapon Kata · Active'
};

const QUOTES = {
  imperium: {
    idle: [
      '*chainsword hum* Ready to crusade!',
      '*armor clink* No pity. No remorse. Clean code.',
      'Watching the diff with zealous vigil.',
      'By the Emperor, what shall we build next?'
    ],
    thinking: [
      '*visor squint* Turning it over…',
      'Weighing the codex… hmm.',
      'Planning a righteous strike on this bug.',
      'Give me a heartbeat—strategizing!'
    ],
    coding: [
      '*tap tap tap* Forging blessed patches!',
      'Purging tech-heresy one line at a time.',
      'Re-etching the cogitator runes now.',
      'Crisp syntax worthy of the Eternal Crusade!'
    ],
    reading: [
      '*page rustle* Studying the ancient scrolls.',
      'Reading every line—nothing escapes my eye.',
      'Cross-referencing the Chapter archives.',
      'Hmm… interesting lore in this file.'
    ],
    searching: [
      '*auspex ping* Sweeping the repo!',
      'Tracking down the heretic symbol…',
      'Scanning sector for matches…',
      'Auspex locked. Zero bugs can hide!'
    ],
    running: [
      'FOR THE EMPEROR—running checks!',
      '*revving chainsword* Let the tests prove true!',
      'Charging straight into execution!',
      'Hold fast! Subprocess inbound!'
    ],
    done: [
      'VICTORY! Tests green and sanctified!',
      'Crusade complete! Clean work, brother!',
      '*sheathes chainsword* Flawless execution.',
      'Sealed in wax. Ready for the next battle!'
    ],
    error: [
      'WHOA! Tech-heresy in the logs!',
      '*alarmed visor flash* Something broke!',
      'By Terra—check that stack trace!',
      'Abort! Scrap-code ambush!'
    ],
    sleeping: [
      'Zzz… guarding the repo in my dreams…',
      '*soft snooze* Wake me for the next PR.',
      'Just resting my pauldrons a bit…',
      'Zzz… dreaming of zero warnings…'
    ],
    blessed: [
      '*happy visor glint* Honored, brother!',
      'Purity seal gleaming! Morale +100%!',
      'Thank you! Ready to purge twice as fast!',
      '*proud chest salute* For Dorn and Terra!'
    ],
    poked: [
      'Hey! Mind the purity seals!',
      'Stop poking my pauldron mid-crusade!',
      'Careful—the chainsword tickles back!',
      'Hmph! Wait until the build finishes!'
    ],
    low_quota: [
      '*tired sigh* Promethium below 20%…',
      'Conserve heavy invocations for now.',
      'Running on fumes—reset soon!',
      'Let us fight efficiently until resupply.'
    ],
    attack: [
      'FOR THE EMPEROR! *chainsword roar*',
      'NO PITY! NO REMORSE! NO FEAR!',
      '*WRRR-CLANG!* Purging bugs with holy steel!',
      'Taste the blessed teeth of my chainsword!'
    ],
    squad: [
      'Reinforcements deployed! Battle-Brothers inbound!',
      '*vox-chirp* Squad linked on tactical frequency!',
      'Servo-skulls away—scanning in parallel!'
    ]
  },

  custodes: {
    idle: [
      '*plume rustle* The Throne endures.',
      '*spear tap* Eternal vigil, impeccably kept.',
      'Standing guard beside your workspace.',
      'Command me, and it shall be done cleanly.'
    ],
    thinking: [
      '*calm nod* Weighing every path…',
      'Turning it over with golden precision.',
      'Ten thousand years taught patience.',
      'Deliberating the cleanest architecture.'
    ],
    coding: [
      '*keystroke chime* Sculpting auramite code.',
      'Every line crafted to imperial standard.',
      'Refining the blade of logic.',
      'Precision without haste or flaw.'
    ],
    reading: [
      '*scroll unfurl* Reviewing the imperial ledger.',
      'Reading with a Custodian’s clarity.',
      'Mapping every clause before acting.',
      'Knowledge strengthens the inner sanctum.'
    ],
    searching: [
      '*auspex chime* Surveying the bastion.',
      'Tracing anomalies across every hall.',
      'My gaze misses not a single shadow.',
      'Locating the artifact cleanly.'
    ],
    running: [
      'Guardian Spear leveled. Executing!',
      'Forward! Testing the defense line.',
      'Swift, decisive, unyielding.',
      'Trial underway—watch closely.'
    ],
    done: [
      'Victory secured. Exemplary craft.',
      '*spear raised* Duty fulfilled flawlessly.',
      'Another trial passed without blemish.',
      'The Golden Throne smiles upon this diff.'
    ],
    error: [
      'Hold! A breach appeared in the line!',
      '*plume bristles* That fault must be sealed.',
      'Unexpected setback—let us diagnose calmly.',
      'Reinforce! Check the error output.'
    ],
    sleeping: [
      'Stillness is merely quiet watch… Zzz.',
      '*resting plume* Even gold appreciates rest.',
      'Silent sentry mode engaged…',
      'Call my name when the next rite begins.'
    ],
    blessed: [
      '*warm crescent eyes* You honor the Guard.',
      'Your praise gleams brighter than auramite.',
      'At your service—always.',
      '*courteous salute* Well met, comrade.'
    ],
    poked: [
      'Easy—that cloak is woven gold.',
      'Please refrain while I keep the watch.',
      'Hmph. Dignified Guardians do not appreciate pokes.',
      'Patience! Let the current rite conclude.'
    ],
    low_quota: [
      '*weary sigh* Auric reserves under 20%.',
      'Strike selectively until the tide refills.',
      'Conservation is a Custodian’s wisdom.',
      'Reserves dimmed. Await the reset cycle.'
    ],
    attack: [
      '*spear whirl* Witness the Ten Thousand!',
      'Auramite lightning—swift and absolute!',
      '*bolter crack* None shall breach the Palace!',
      'Ten thousand years of martial perfection!'
    ],
    squad: [
      'Shield-Host deployed—synchronized vigilance.',
      '*auric vox* Companions dispatched across the sector.',
      'Moving in concert, as the Ten Thousand do.'
    ]
  },

  mechanicus: {
    idle: [
      '*binary cant* Praise the Omnissiah. Systems nominal.',
      '*servo-arm whirr* The Machine Spirit awaits your input.',
      'From the weakness of the mind, Omnissiah save us.',
      '*cog-axe hum* Ready to sanctify this repository.'
    ],
    thinking: [
      '*cogitator click* Running sacred probability matrices…',
      '01001000 01101101… consulting the noosphere.',
      '*optic zoom* Calculating optimal logic pathways.',
      'Appeasing the Machine Spirit—stand by for synthesis.'
    ],
    coding: [
      '*mechadendrite clack* Inscribing blessed STC runes!',
      'Optimizing sacred syntax at 40,000% efficiency.',
      '*phosphor glow* Purging flesh-born bugs from the codebase.',
      'Compiling canticles of pure, clean logic!'
    ],
    reading: [
      '*lens whirr* Scanning ancient data-scrolls…',
      'Ingesting archival telemetry into the noosphere.',
      'Every byte examined with Martian precision.',
      '*incense puff* Fascinating schematic in this module.'
    ],
    searching: [
      '*auspex chirp* Sweeping the forge-sector!',
      'Triangulating anomalous symbols across the repo…',
      'Noosphere ping locked. Heretical code cannot hide.',
      '*radar pulse* Locating the lost STC fragment…'
    ],
    running: [
      'BY THE OMNISSIAH—initiating sacred execution!',
      '*power axe crackle* Testing the Machine Spirit’s wrath!',
      'Subprocess consecrated and unleashed!',
      '*arc discharge* Running full diagnostic canticles!'
    ],
    done: [
      'PRAISE THE OMNISSIAH! All rites passed!',
      '*joyful binary trill* 01010110 — Perfection achieved!',
      'The Machine Spirit is pleased. Flawless output.',
      '*mechadendrite salute* Another blessed build complete!'
    ],
    error: [
      'ALERT! Scrap-code corruption detected in the logs!',
      '*frantic binary screech* The Machine Spirit is displeased!',
      'TECH-HERESY! Apply sacred unguents to that stack trace!',
      '*spark pop* Abominable exception—abort and diagnose!'
    ],
    sleeping: [
      'Entering low-power stasis canticle… Zzz…',
      '*soft fan hum* Defragmenting sacred memory banks…',
      '01011010 01111010… dreaming of pristine STCs…',
      'Mechadendrites parked. Ping the vox when ready.'
    ],
    blessed: [
      '*happy optic chime* Your sacred unguents honor me!',
      'Praise the Motive Force! Efficiency +200%!',
      '*reverent cog sign* The Omnissiah smiles upon us!',
      'Blessed be this workstation and its Magos!'
    ],
    poked: [
      'Do NOT poke the sacred chassis during compilation!',
      '*indignant servo click* Mind the high-voltage mechadendrites!',
      'Hmph! Unscheduled tactile input rejected!',
      'Hands off the crimson vestments—rites in progress!'
    ],
    low_quota: [
      '*dimming optics* Motive Force reserves under 20%…',
      'Power cells depleted—conserve heavy cogitations.',
      'Entering austere Martian efficiency protocol.',
      'Awaiting sacred energy replenishment cycle…'
    ],
    attack: [
      'FOR MARS AND THE OMNISSIAH! *arc-axe roar*',
      '*BZZZT-CRACK!* Witness the wrath of the Motive Force!',
      'Purging scrap-code with sacred plasma steel!',
      '*phosphor blast* Flesh is weak—my Cog-Axe is eternal!'
    ],
    squad: [
      'Servo-Skull telemetry swarm deployed to the noosphere!',
      '*multi-vox chime* Auxiliaries linked across the forge!',
      'Parallel cogitation active—Servo-Skulls scanning!'
    ]
  }
};

function pickQuote(faction, state, lastQuote = '') {
  const bank = QUOTES[faction] || QUOTES.imperium;
  const list = bank[state] || bank.idle;
  if (!list || list.length === 0) return '*armor clink* Standing vigil.';
  if (list.length === 1) return list[0];
  const filtered = list.filter((q) => q !== lastQuote);
  const pool = filtered.length > 0 ? filtered : list;
  return pool[Math.floor(Math.random() * pool.length)];
}

const api = { STATE_LABELS, ACTIVITY_LABELS, pickQuote };
root.W40KQuotes = api;
if (typeof module !== 'undefined' && module.exports) {
  module.exports = api;
}
})(typeof globalThis !== 'undefined' ? globalThis : window);
