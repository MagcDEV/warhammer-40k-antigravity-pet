<p align="center">
  <img src="assets/logo.svg" alt="Warhammer 40K Companion" width="104" />
</p>

<h1 align="center">Warhammer 40K Companion for Google Antigravity</h1>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/Code-MIT-C89B4B?style=flat-square" alt="Code license MIT" /></a>
  <img src="https://img.shields.io/badge/Version-1.3.0-8F2D2D?style=flat-square" alt="Version 1.3.0" />
  <img src="https://img.shields.io/badge/Zero%20Dependencies-C89B4B?style=flat-square" alt="Zero Dependencies" />
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-202228?style=flat-square" alt="macOS · Windows · Linux" />
</p>

<p align="center">
  Chibi <strong>Brother Valerius</strong> (Black Templar Initiate), <strong>Aurelian</strong> (Adeptus Custodes), and <strong>Magos Caelix</strong> (Adeptus Mechanicus) for your Antigravity sidebar.<br />
  Live lifecycle-hook reactions, 4-frame weapon combat animations, cel-shaded Servo-Skull subagent squads, Orchestrator tracking, thought bubbles, and real-time context &amp; quota telemetry.
</p>

<p align="center">
  <img src="docs/images/weapons-showcase.png" width="880" alt="4-frame weapon combat animations for Black Templar Chainsword Strike, Custodes Guardian Spear Kata, and Mechanicus Omnissian Power Axe Kata" />
</p>

## Highlights

- **Three cel-shaded chibi companions, 36 poses + 12 weapon frames.** Leave on **Auto** to switch live with your Antigravity theme (dark themes → **Black Templar**, light themes → **Custodes**, with subtle *Warp Rift* accent harmony), or click **Templar** / **Custodes** / **AdMech** anytime — featuring **Magos Caelix** with a **Forge World Mars** iron, crimson-copper & phosphor-emerald theme.
- **Smooth 60fps dual-layer crossfade & choreographed weapon combat.** Pre-decoded WebP sprites fade seamlessly without flashing or resetting the idle breathing cycle. Click **`⚔ Strike`** for a 4-frame **Chainsword Strike**, **Guardian Spear Kata**, or **Omnissian Power Axe Kata** (wind-up → cleave/thrust → sweep → guard/discharge with variable anime timing and synthesized SFX), or pin **`⚔ Weapon Kata`** from **Rites & Poses (`⚡`)**.
- **Orchestrator dual-model detection.** Automatically detects dual-model Orchestrator sessions and shows **`Orchestrator (Neon)`** / **`(Carbon)`** / **`(Argon)`** on the **Context** card, with the live **`Active Phase`** (e.g. `Executing · Gemini Helium` / `Planning · Gemini 4 Neon`) inside **Details**.
- **Upgraded cel-shaded Servo-Skull subagent squads ("Squad Deployed").** Detects active subagents from lifecycle hooks and transcripts: up to 4 bespoke, high-detail cel-shaded **Servo-Skulls** (**Auspex Scanner**, **Mechadendrite Scribe**, **Vox-Caster**, and **Iron-Halo Relic**) matched to each subagent's role orbit your companion with rotating tactical reticles, pulsing optical scan beams, and glowing anti-grav thrusters, alongside a **`⚔ SQUAD DEPLOYED · N`** roster bar. You can also click **`☠ Preview Servo-Skulls`** inside **Rites & Poses (`⚡`)** anytime.
- **Readable thought bubbles.** Centered glowing pill bubbles with descending thought dots stay visible for **`14s`** by default (configurable to `25s` or `Always On` in **Settings**), pause on hover, click to cycle quotes, and protect reaction bubbles from rapid hook overwrites.
- **Live Context & Model Quotas.** Tracks conversation tokens, cache hit rate, and full token breakdown directly from Antigravity transcripts, plus **Gemini** and **Claude & GPT** weekly & 5-hour quotas via `agy usage --json`.
- **Zero npm dependencies & zero prompt token cost.** Built strictly with Node.js ESM, classic browser UMD/IIFE scripts (full SafeContentFrame compatibility), `--w40k-*` namespaced CSS variables, and Antigravity's built-in `sidecar_sdk`.

<p align="center">
  <img src="docs/images/roster-showcase.png" width="880" alt="Full 36-pose chibi roster for Black Templar, Adeptus Custodes, and Adeptus Mechanicus plus 4 specialist Servo-Skulls" />
</p>

## Quick Install

Requires **Google Antigravity** with plugin/sidecar support, **Node.js 20 or later**, and optionally a signed-in **Antigravity CLI (`agy`)** on your `PATH` for live quota meters.

### 1. Install with the CLI (macOS & Linux)

```sh
agy plugin install https://github.com/MagcDEV/warhammer-40k-antigravity-pet
```

Restart Antigravity (or toggle the plugin in **Plugins / Customizations**), then click **`+`** in the side pane header and choose **40K Companion**.

### 2. Install from a local clone

```sh
git clone https://github.com/MagcDEV/warhammer-40k-antigravity-pet.git
cd warhammer-40k-antigravity-pet
```

**macOS & Linux**

```sh
chmod +x scripts/run-hook.sh scripts/install.sh
sh scripts/install.sh
```

**Windows PowerShell**

```powershell
.\scripts\install.ps1
```

If PowerShell blocks script execution, run:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

Both installers copy the plugin to `~/.gemini/config/plugins/warhammer-40k-companion/` (`%USERPROFILE%\.gemini\config\plugins\warhammer-40k-companion\` on Windows, automatically configuring `hooks.json` for `node`).

## Controls

- **Click the companion**: anoint while idle/resting (`HONORED` + `✦` counter + chime SFX) or poke while busy (`HMPH!`).
- **`⚔ Strike`**: trigger the 4-frame weapon combo with battle cry and synthesized weapon SFX.
- **`Auto` | `Templar` | `Custodes` | `AdMech`**: follow your theme automatically or lock a character.
- **Rites & Poses (`⚡`)**: pin any pose (`Coding`, `Searching`, `Error`, `Sleeping`, `⚔ Weapon Kata`, etc.), toggle **`☠ Preview Servo-Skulls`**, or click **`↺ Auto · Follow Agent`** to resume live hook tracking.
- **Settings (`⚙`)**: set companion override, quota binding, thought bubble duration (`14s` / `25s` / `Always On`), quiet mode, SFX, card visibility, and **Ignore Reduced Motion**.
- **Thought Bubble**: hover to pause dismissal, click to cycle quotes.

## Development & Tests

```sh
npm test
```

Runs `node --test tests/companion.test.mjs`, covering all 6 hook events & strict protojson stdout, `agy usage --json` parsing, transcript context & Orchestrator/subagent detection, all 48 WebP character sprites + 3 avatars + 4 specialist Servo-Skull WebP sprites, classic SafeContentFrame script compatibility, `--w40k-*` CSS token namespacing, the cross-platform installer, and (when Antigravity's `sidecar_sdk` is present) live sidecar HTTP routes & token auth.

## Troubleshooting

- **Panel shows old version after updating**: toggle **Warhammer 40K: Companion** off and back on in **Plugins / Customizations** (or restart Antigravity) so the running sidecar restarts cleanly.
- **Animations appear still**: if your OS has reduced motion enabled (`prefers-reduced-motion: reduce`), toggle **Ignore Reduced Motion** inside **Settings (`⚙`)**.
- **Model Quotas says awaiting telemetry**: confirm `agy usage --json` works in your terminal and that you are signed in to the Antigravity CLI.

## Inspiration & Disclaimer

Inspired by the wonderful [gemini-chan-antigravity-pet](https://github.com/OrangeOrcaDraws/gemini-chan-antigravity-pet) plugin architecture and companion UX.

This is an unofficial, non-commercial fan project. Warhammer 40,000, Space Marines, Black Templars, Adeptus Custodes, and Adeptus Mechanicus are trademarks of Games Workshop Ltd. Code is licensed under the [MIT License](LICENSE).
