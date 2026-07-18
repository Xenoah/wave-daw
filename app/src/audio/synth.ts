// Built-in polyphonic subtractive synth. Notes are scheduled as node clusters,
// which makes it work identically on AudioContext and OfflineAudioContext.

import type { SynthParams } from '../model';

export interface VoiceHandle { stop(when: number): void; kill(): void; }

export function midiToFreq(pitch: number): number {
  return 440 * Math.pow(2, (pitch - 69) / 12);
}

/**
 * Schedule one note. `start`/`stop` are absolute context times (seconds).
 * If `cutoffOverride` given (automation), it replaces params.cutoff base.
 * Returns a handle usable to stop early (live input).
 */
export function scheduleNote(
  ctx: BaseAudioContext,
  dest: AudioNode,
  p: SynthParams,
  pitch: number,
  velocity: number,
  start: number,
  stop: number | null,
  cutoffOverride?: number,
): VoiceHandle {
  const freq = midiToFreq(pitch);
  const vel = Math.max(0.02, Math.min(1, velocity));

  const osc1 = ctx.createOscillator();
  osc1.type = p.wave1; osc1.frequency.setValueAtTime(freq, start);
  const osc2 = ctx.createOscillator();
  osc2.type = p.wave2; osc2.frequency.setValueAtTime(freq, start);
  osc2.detune.setValueAtTime(p.osc2Detune, start);
  const sub = ctx.createOscillator();
  sub.type = 'sine'; sub.frequency.setValueAtTime(freq / 2, start);

  const g1 = ctx.createGain(); g1.gain.value = 1 - p.osc2Mix * 0.5;
  const g2 = ctx.createGain(); g2.gain.value = p.osc2Mix;
  const gs = ctx.createGain(); gs.gain.value = p.sub;

  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.Q.setValueAtTime(p.resonance, start);

  const cutoffBase = Math.max(40, Math.min(18000, cutoffOverride ?? p.cutoff));
  const envPeak = Math.min(19000, cutoffBase + p.filterEnv * cutoffBase * 7);
  filter.frequency.setValueAtTime(p.filterEnv > 0 ? envPeak : cutoffBase, start);
  if (p.filterEnv > 0) {
    filter.frequency.setTargetAtTime(cutoffBase, start, Math.max(0.01, p.decay * 0.6));
  }

  const amp = ctx.createGain();
  const peak = vel * p.gain;
  amp.gain.setValueAtTime(0, start);
  amp.gain.linearRampToValueAtTime(peak, start + Math.max(0.001, p.attack));
  amp.gain.setTargetAtTime(peak * p.sustain, start + Math.max(0.001, p.attack), Math.max(0.005, p.decay / 3));

  osc1.connect(g1); osc2.connect(g2); sub.connect(gs);
  g1.connect(filter); g2.connect(filter); gs.connect(filter);
  filter.connect(amp); amp.connect(dest);

  const startClamped = Math.max(start, ctx.currentTime);
  osc1.start(startClamped); osc2.start(startClamped); sub.start(startClamped);

  let stopped = false;
  const doStop = (when: number) => {
    if (stopped) return; stopped = true;
    const rel = Math.max(0.01, p.release);
    const w = Math.max(when, ctx.currentTime);
    amp.gain.cancelScheduledValues(w);
    amp.gain.setTargetAtTime(0, w, rel / 4);
    const end = w + rel + 0.15;
    osc1.stop(end); osc2.stop(end); sub.stop(end);
  };
  if (stop !== null) doStop(stop);

  return {
    stop: doStop,
    kill() {
      if (!stopped) { stopped = true; }
      try { osc1.stop(); osc2.stop(); sub.stop(); } catch { /* already stopped */ }
      amp.disconnect();
    },
  };
}
