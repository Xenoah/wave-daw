// Effect chain construction. Works on both AudioContext and OfflineAudioContext.

import type { FxChain } from '../model';
import { beatsToSeconds } from '../model';

export interface FxNodes {
  input: AudioNode;
  output: AudioNode;
  eqLow: BiquadFilterNode; eqMid: BiquadFilterNode; eqHigh: BiquadFilterNode;
  eqWetIn: GainNode; eqBypassIn: GainNode; eqBypassOut: GainNode;
  comp: DynamicsCompressorNode; compMakeup: GainNode;
  compWetIn: GainNode; compDryIn: GainNode;
  delay: DelayNode; delayFb: GainNode; delayWet: GainNode; delayDryPass: GainNode; delayIn: GainNode;
  reverb: ConvolverNode; reverbWet: GainNode; reverbDryPass: GainNode; reverbIn: GainNode;
}

// Generated exponential-decay noise impulse response for the reverb.
export function makeImpulseResponse(ctx: BaseAudioContext, size: number, damp: number): AudioBuffer {
  const dur = 0.4 + size * 4.0;
  const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    let lp = 0;
    const dampCoef = 0.15 + damp * 0.8; // one-pole lowpass amount
    for (let i = 0; i < len; i++) {
      const t = i / len;
      const env = Math.pow(1 - t, 1.6 + size * 1.4);
      const n = (Math.random() * 2 - 1) * env;
      lp = lp + (n - lp) * (1 - dampCoef);
      d[i] = lp;
    }
    // small pre-delay
    const pre = Math.floor(ctx.sampleRate * 0.012);
    for (let i = len - 1; i >= pre; i--) d[i] = d[i - pre];
    for (let i = 0; i < pre; i++) d[i] = 0;
  }
  return buf;
}

export function createFxChain(ctx: BaseAudioContext, fx: FxChain, bpm: number): FxNodes {
  const input = ctx.createGain();

  // EQ: low shelf -> peaking -> high shelf, with parallel bypass gains
  const eqLow = ctx.createBiquadFilter(); eqLow.type = 'lowshelf'; eqLow.frequency.value = 200;
  const eqMid = ctx.createBiquadFilter(); eqMid.type = 'peaking'; eqMid.Q.value = 0.9;
  const eqHigh = ctx.createBiquadFilter(); eqHigh.type = 'highshelf'; eqHigh.frequency.value = 4000;
  const eqWetIn = ctx.createGain(); const eqBypassIn = ctx.createGain(); const eqBypassOut = ctx.createGain();
  input.connect(eqWetIn); eqWetIn.connect(eqLow); eqLow.connect(eqMid); eqMid.connect(eqHigh); eqHigh.connect(eqBypassOut);
  input.connect(eqBypassIn); eqBypassIn.connect(eqBypassOut);

  // Compressor with makeup, dry/wet switch gains
  const comp = ctx.createDynamicsCompressor();
  const compMakeup = ctx.createGain();
  const compWetIn = ctx.createGain(); const compDryIn = ctx.createGain();
  const compOut = ctx.createGain();
  eqBypassOut.connect(compWetIn); compWetIn.connect(comp); comp.connect(compMakeup); compMakeup.connect(compOut);
  eqBypassOut.connect(compDryIn); compDryIn.connect(compOut);

  // Delay (feedback) wet path + dry pass
  const delayIn = ctx.createGain();
  const delay = ctx.createDelay(4);
  const delayFb = ctx.createGain();
  const delayWet = ctx.createGain(); const delayDryPass = ctx.createGain();
  const delayOut = ctx.createGain();
  compOut.connect(delayDryPass); delayDryPass.connect(delayOut);
  compOut.connect(delayIn); delayIn.connect(delay); delay.connect(delayFb); delayFb.connect(delay);
  delay.connect(delayWet); delayWet.connect(delayOut);

  // Reverb wet path + dry pass
  const reverbIn = ctx.createGain();
  const reverb = ctx.createConvolver();
  const reverbWet = ctx.createGain(); const reverbDryPass = ctx.createGain();
  const output = ctx.createGain();
  delayOut.connect(reverbDryPass); reverbDryPass.connect(output);
  delayOut.connect(reverbIn); reverbIn.connect(reverb); reverb.connect(reverbWet); reverbWet.connect(output);

  const nodes: FxNodes = {
    input, output, eqLow, eqMid, eqHigh, eqWetIn, eqBypassIn, eqBypassOut,
    comp, compMakeup, compWetIn, compDryIn,
    delay, delayFb, delayWet, delayDryPass, delayIn,
    reverb, reverbWet, reverbDryPass, reverbIn,
  };
  applyFxParams(nodes, fx, bpm, ctx);
  return nodes;
}

export function applyFxParams(n: FxNodes, fx: FxChain, bpm: number, ctx: BaseAudioContext): void {
  const t = ctx.currentTime;
  // EQ — wet path gated by eqWetIn, dry path by eqBypassIn (never both)
  n.eqWetIn.gain.setValueAtTime(fx.eq.enabled ? 1 : 0, t);
  n.eqBypassIn.gain.setValueAtTime(fx.eq.enabled ? 0 : 1, t);
  n.eqLow.gain.setValueAtTime(fx.eq.lowGain, t);
  n.eqMid.gain.setValueAtTime(fx.eq.midGain, t);
  n.eqMid.frequency.setValueAtTime(fx.eq.midFreq, t);
  n.eqHigh.gain.setValueAtTime(fx.eq.highGain, t);

  // Comp
  if (fx.comp.enabled) {
    n.compWetIn.gain.setValueAtTime(1, t); n.compDryIn.gain.setValueAtTime(0, t);
    n.comp.threshold.setValueAtTime(fx.comp.threshold, t);
    n.comp.ratio.setValueAtTime(fx.comp.ratio, t);
    n.comp.attack.setValueAtTime(fx.comp.attack, t);
    n.comp.release.setValueAtTime(fx.comp.release, t);
    n.comp.knee.setValueAtTime(6, t);
    n.compMakeup.gain.setValueAtTime(Math.pow(10, fx.comp.makeup / 20), t);
  } else {
    n.compWetIn.gain.setValueAtTime(0, t); n.compDryIn.gain.setValueAtTime(1, t);
  }
  // Delay
  const delayTime = fx.delay.sync ? Math.min(4, beatsToSeconds(fx.delay.division * 4, bpm)) : fx.delay.time;
  n.delay.delayTime.setValueAtTime(Math.max(0.001, delayTime), t);
  n.delayFb.gain.setValueAtTime(fx.delay.enabled ? fx.delay.feedback : 0, t);
  n.delayWet.gain.setValueAtTime(fx.delay.enabled ? fx.delay.mix : 0, t);
  n.delayIn.gain.setValueAtTime(fx.delay.enabled ? 1 : 0, t);
  n.delayDryPass.gain.setValueAtTime(1, t);
  // Reverb
  n.reverbWet.gain.setValueAtTime(fx.reverb.enabled ? fx.reverb.mix : 0, t);
  n.reverbIn.gain.setValueAtTime(fx.reverb.enabled ? 1 : 0, t);
  n.reverbDryPass.gain.setValueAtTime(1, t);
}

// The reverb impulse must be set (and regenerated when size/damp change).
export function updateReverbIr(n: FxNodes, ctx: BaseAudioContext, size: number, damp: number): void {
  n.reverb.buffer = makeImpulseResponse(ctx, size, damp);
}
