(function (root) {
'use strict';

let audioCtx = null;

function getCtx() {
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;
  if (!audioCtx) {
    try {
      audioCtx = new Ctor();
    } catch {
      return null;
    }
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function tone(ctx, { freq, endFreq, type = 'sine', start = 0, duration = 0.14, gain = 0.06 }) {
  const now = ctx.currentTime + start;
  const osc = ctx.createOscillator();
  const vol = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  if (endFreq && endFreq !== freq) {
    osc.frequency.exponentialRampToValueAtTime(endFreq, now + duration);
  }
  vol.gain.setValueAtTime(0.0001, now);
  vol.gain.linearRampToValueAtTime(gain, now + Math.min(0.015, duration * 0.25));
  vol.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  osc.connect(vol);
  vol.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + duration + 0.02);
}

function playCue(cue, faction = 'imperium', enabled = true) {
  if (!enabled) return;
  const ctx = getCtx();
  if (!ctx) return;

  const pitchShift = faction === 'custodes' ? 1.12 : faction === 'mechanicus' ? 1.06 : faction === 'warp' ? 0.92 : 1.0;

  switch (cue) {
    case 'blessed':
      if (faction === 'mechanicus') {
        // Sacred Martian binary-cant harmonic chime
        tone(ctx, { freq: 587.33, type: 'sine', start: 0, duration: 0.14, gain: 0.045 });
        tone(ctx, { freq: 880, type: 'triangle', start: 0.07, duration: 0.18, gain: 0.04 });
        tone(ctx, { freq: 1174.66, type: 'sine', start: 0.14, duration: 0.28, gain: 0.038 });
      } else {
        tone(ctx, { freq: 523.25 * pitchShift, type: 'triangle', start: 0, duration: 0.24, gain: 0.055 });
        tone(ctx, { freq: 659.25 * pitchShift, type: 'sine', start: 0.07, duration: 0.28, gain: 0.045 });
        tone(ctx, { freq: 783.99 * pitchShift, type: 'sine', start: 0.14, duration: 0.36, gain: 0.04 });
      }
      break;

    case 'poked':
      tone(ctx, { freq: 640 * pitchShift, endFreq: 320 * pitchShift, type: 'square', start: 0, duration: 0.065, gain: 0.025 });
      tone(ctx, { freq: 420 * pitchShift, endFreq: 260 * pitchShift, type: 'sawtooth', start: 0.06, duration: 0.075, gain: 0.02 });
      break;

    case 'done':
      tone(ctx, { freq: 392 * pitchShift, type: 'triangle', start: 0, duration: 0.18, gain: 0.05 });
      tone(ctx, { freq: 587.33 * pitchShift, type: 'triangle', start: 0.11, duration: 0.34, gain: 0.055 });
      break;

    case 'error':
      tone(ctx, { freq: 220, endFreq: 165, type: 'sawtooth', start: 0, duration: 0.14, gain: 0.038 });
      tone(ctx, { freq: 185, endFreq: 130, type: 'sawtooth', start: 0.16, duration: 0.18, gain: 0.038 });
      break;

    case 'attack':
      if (faction === 'custodes') {
        // Auramite Guardian Spear whirl + bright energy cleave + bolter crack
        tone(ctx, { freq: 440, endFreq: 980, type: 'triangle', start: 0, duration: 0.12, gain: 0.05 });
        tone(ctx, { freq: 1180, endFreq: 520, type: 'sine', start: 0.11, duration: 0.19, gain: 0.05 });
        tone(ctx, { freq: 210, endFreq: 95, type: 'sawtooth', start: 0.28, duration: 0.09, gain: 0.045 });
        tone(ctx, { freq: 660, endFreq: 1320, type: 'triangle', start: 0.36, duration: 0.22, gain: 0.045 });
      } else if (faction === 'mechanicus') {
        // Omnissian Power Axe arc-charge + plasma cleave + mechadendrite phosphor zap
        tone(ctx, { freq: 260, endFreq: 780, type: 'sawtooth', start: 0, duration: 0.15, gain: 0.038 });
        tone(ctx, { freq: 940, endFreq: 310, type: 'square', start: 0.14, duration: 0.16, gain: 0.03 });
        tone(ctx, { freq: 520, endFreq: 1240, type: 'triangle', start: 0.29, duration: 0.14, gain: 0.042 });
        tone(ctx, { freq: 1480, endFreq: 420, type: 'sine', start: 0.41, duration: 0.16, gain: 0.045 });
      } else {
        // Black Templar revving chainsword growl + heavy slash clang
        tone(ctx, { freq: 92, endFreq: 185, type: 'sawtooth', start: 0, duration: 0.22, gain: 0.04 });
        tone(ctx, { freq: 185, endFreq: 112, type: 'square', start: 0.2, duration: 0.16, gain: 0.032 });
        tone(ctx, { freq: 132, endFreq: 245, type: 'sawtooth', start: 0.34, duration: 0.2, gain: 0.042 });
        tone(ctx, { freq: 520, endFreq: 180, type: 'triangle', start: 0.42, duration: 0.12, gain: 0.04 });
      }
      break;

    case 'click':
    default:
      tone(ctx, { freq: 520 * pitchShift, endFreq: 380 * pitchShift, type: 'triangle', start: 0, duration: 0.045, gain: 0.028 });
      break;
  }
}

const api = { playCue };
root.W40KSfx = api;
if (typeof module !== 'undefined' && module.exports) {
  module.exports = api;
}
})(typeof globalThis !== 'undefined' ? globalThis : window);
