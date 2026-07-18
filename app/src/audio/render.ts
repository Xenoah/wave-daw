// Offline rendering for WAV / stem export. Rebuilds the project graph on an
// OfflineAudioContext, including automation. Bridge (VST3) tracks are baked
// via the supplied async callback before graph construction.

import type { Project, Track, MidiClip, AudioClip, Note } from '../model';
import { beatsToSeconds, secondsToBeats, laneValueAt, clipEndBeat, projectLengthBeats, parseVstAutoParam } from '../model';
import { createFxChain, applyFxParams, updateReverbIr } from './fx';
import { scheduleNote } from './synth';

export interface BridgeBakeInput {
  track: Track;
  /** dry input (post clip-gain/fades mixdown) for fx plugins; silence for instruments */
  input: [Float32Array, Float32Array];
  /** absolute note events (seconds) for instrument plugins */
  notes: { pitch: number; velocity: number; startSec: number; endSec: number }[];
  /** Sample-positioned normalized VST parameter events for every chain slot. */
  parameterEvents: { sample: number; pluginIndex: number; paramId: number; value: number }[];
  sampleRate: number;
}

export type BridgeBaker = (inp: BridgeBakeInput) => Promise<[Float32Array, Float32Array]>;

export interface RenderOptions {
  sampleRate?: number;
  soloTrackId?: string | null;   // render only this track (stem)
  tailSec?: number;
  bridgeBaker?: BridgeBaker | null;
}

function collectNotes(t: Track, bpm: number): { pitch: number; velocity: number; startSec: number; endSec: number }[] {
  const out: { pitch: number; velocity: number; startSec: number; endSec: number }[] = [];
  for (const c of t.clips) {
    if (c.kind !== 'midi') continue;
    const mc = c as MidiClip;
    for (const n of mc.notes) {
      if (n.start < 0 || n.start >= mc.length) continue;
      const s = beatsToSeconds(mc.start + n.start, bpm);
      out.push({ pitch: n.pitch, velocity: n.velocity, startSec: s, endSec: s + beatsToSeconds(n.length, bpm) });
    }
  }
  return out;
}

export function collectBridgeParameterEvents(
  track: Track, bpm: number, sampleRate: number, frameCount: number, blockSize = 512,
): { sample: number; pluginIndex: number; paramId: number; value: number }[] {
  const events: { sample: number; pluginIndex: number; paramId: number; value: number }[] = [];
  for (const lane of track.automation) {
    if (!lane.enabled || !lane.points.length) continue;
    const vst = parseVstAutoParam(lane.param); if (!vst) continue;
    const pluginIndex = track.bridgeSlots.findIndex(slot => slot.id === vst.slotId);
    if (pluginIndex < 0 || track.bridgeSlots[pluginIndex].bypass) continue;
    for (let sample = 0; sample < frameCount; sample += blockSize) {
      const value = laneValueAt(lane, secondsToBeats(sample / sampleRate, bpm));
      if (value !== null) events.push({ sample, pluginIndex, paramId: vst.parameterId, value: Math.max(0, Math.min(1, value)) });
    }
  }
  return events;
}

function scheduleClipSource(ctx: BaseAudioContext, dest: AudioNode, c: AudioClip, buf: AudioBuffer, bpm: number) {
  const when = beatsToSeconds(c.start, bpm);
  const src = ctx.createBufferSource(); src.buffer = buf;
  const g = ctx.createGain();
  src.connect(g); g.connect(dest);
  const dur = c.duration;
  if (c.fadeIn > 0) { g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(c.gain, when + c.fadeIn); }
  else g.gain.setValueAtTime(c.gain, when);
  if (c.fadeOut > 0 && dur - c.fadeOut > 0) {
    g.gain.setValueAtTime(c.gain, when + dur - c.fadeOut);
    g.gain.linearRampToValueAtTime(0, when + dur);
  }
  src.start(when, c.offset, dur);
}

/** Render the dry clip/synth mixdown of a track (used as bridge FX input). */
async function renderTrackDry(t: Track, project: Project, buffers: Map<string, AudioBuffer>, sampleRate: number, lengthS: number): Promise<[Float32Array, Float32Array]> {
  const frames = Math.max(1, Math.ceil(lengthS * sampleRate));
  const ctx = new OfflineAudioContext(2, frames, sampleRate);
  for (const c of t.clips) {
    if (c.kind === 'audio') {
      const buf = buffers.get(c.fileId); if (!buf) continue;
      scheduleClipSource(ctx, ctx.destination, c, buf, project.bpm);
    } else {
      const cutLane = t.automation.find(l => l.enabled && l.param === 'synth.cutoff' && l.points.length);
      for (const n of c.notes) {
        if (n.start < 0 || n.start >= c.length) continue;
        const startBeat = c.start + n.start;
        const start = beatsToSeconds(startBeat, project.bpm);
        scheduleNote(ctx, ctx.destination, t.synth, n.pitch, n.velocity, start,
          start + beatsToSeconds(n.length, project.bpm), cutLane ? laneValueAt(cutLane, startBeat) ?? undefined : undefined);
      }
    }
  }
  const out = await ctx.startRendering();
  return [out.getChannelData(0).slice(), out.getChannelData(1).slice()];
}

export async function renderProject(
  project: Project,
  buffers: Map<string, AudioBuffer>,
  opts: RenderOptions = {},
): Promise<AudioBuffer> {
  const sampleRate = opts.sampleRate ?? 44100;
  const tail = opts.tailSec ?? 2;
  const lengthBeats = projectLengthBeats(project);
  const lengthS = beatsToSeconds(lengthBeats, project.bpm) + tail;
  const frames = Math.max(sampleRate, Math.ceil(lengthS * sampleRate));

  // bake bridge tracks first (async, can't run inside OfflineAudioContext graph)
  const baked = new Map<string, [Float32Array, Float32Array]>();
  if (opts.bridgeBaker) {
    for (const t of project.tracks) {
      const activeSlots = t.bridgeSlots.filter(s => !s.bypass);
      if (!activeSlots.length) continue;
      if (opts.soloTrackId && t.id !== opts.soloTrackId) continue;
      const hasInstrument = activeSlots.some(s => s.kind === 'instrument');
      const notes = hasInstrument ? collectNotes(t, project.bpm) : [];
      const input: [Float32Array, Float32Array] = hasInstrument
        ? [new Float32Array(frames), new Float32Array(frames)]
        : await renderTrackDry(t, project, buffers, sampleRate, lengthS);
      const parameterEvents = collectBridgeParameterEvents(t, project.bpm, sampleRate, frames);
      baked.set(t.id, await opts.bridgeBaker({ track: t, input, notes, parameterEvents, sampleRate }));
    }
  }

  const ctx = new OfflineAudioContext(2, frames, sampleRate);
  const masterFx = createFxChain(ctx, project.masterFx, project.bpm);
  updateReverbIr(masterFx, ctx, project.masterFx.reverb.size, project.masterFx.reverb.damp);
  const masterGain = ctx.createGain(); masterGain.gain.value = project.masterGain;
  masterFx.output.connect(masterGain); masterGain.connect(ctx.destination);

  const anySolo = project.tracks.some(x => x.solo);
  for (const t of project.tracks) {
    if (opts.soloTrackId && t.id !== opts.soloTrackId) continue;
    const audible = !t.mute && (!anySolo || t.solo || !!opts.soloTrackId);
    if (!audible) continue;

    const clipBus = ctx.createGain();
    const fx = createFxChain(ctx, t.fx, project.bpm);
    updateReverbIr(fx, ctx, t.fx.reverb.size, t.fx.reverb.damp);
    const gain = ctx.createGain(); gain.gain.value = t.gain;
    const panner = ctx.createStereoPanner(); panner.pan.value = t.pan;
    clipBus.connect(fx.input); fx.output.connect(gain); gain.connect(panner); panner.connect(masterFx.input);

    const bakedBuf = baked.get(t.id);
    if (bakedBuf) {
      const ab = ctx.createBuffer(2, bakedBuf[0].length, sampleRate);
      ab.getChannelData(0).set(bakedBuf[0]); ab.getChannelData(1).set(bakedBuf[1]);
      const src = ctx.createBufferSource(); src.buffer = ab; src.connect(clipBus); src.start(0);
    } else {
      for (const c of t.clips) {
        if (c.kind === 'audio') {
          const buf = buffers.get(c.fileId); if (!buf) continue;
          scheduleClipSource(ctx, clipBus, c, buf, project.bpm);
        } else {
          const mc = c as MidiClip;
          const cutLane = t.automation.find(l => l.enabled && l.param === 'synth.cutoff' && l.points.length);
          for (const n of mc.notes as Note[]) {
            if (n.start < 0 || n.start >= mc.length) continue;
            const sB = mc.start + n.start;
            const s = beatsToSeconds(sB, project.bpm);
            scheduleNote(ctx, clipBus, t.synth, n.pitch, n.velocity, s, s + beatsToSeconds(n.length, project.bpm),
              cutLane ? laneValueAt(cutLane, sB) ?? undefined : undefined);
          }
        }
      }
    }

    // automation
    for (const lane of t.automation) {
      if (!lane.enabled || !lane.points.length || lane.param === 'synth.cutoff') continue;
      const param =
        lane.param === 'gain' ? gain.gain :
        lane.param === 'pan' ? panner.pan :
        lane.param === 'eq.low' ? fx.eqLow.gain :
        lane.param === 'eq.mid' ? fx.eqMid.gain :
        lane.param === 'eq.high' ? fx.eqHigh.gain :
        lane.param === 'delay.mix' ? fx.delayWet.gain :
        lane.param === 'delay.feedback' ? fx.delayFb.gain :
        lane.param === 'reverb.mix' ? fx.reverbWet.gain : null;
      if (!param) continue;
      const first = lane.points[0];
      param.setValueAtTime(first.value, 0);
      for (const pt of lane.points) {
        param.linearRampToValueAtTime(pt.value, beatsToSeconds(pt.beat, project.bpm));
      }
    }
  }

  return ctx.startRendering();
}

export async function renderStems(
  project: Project,
  buffers: Map<string, AudioBuffer>,
  opts: RenderOptions = {},
): Promise<{ track: Track; buffer: AudioBuffer }[]> {
  const out: { track: Track; buffer: AudioBuffer }[] = [];
  for (const t of project.tracks) {
    if (!t.clips.length) continue;
    const buffer = await renderProject(project, buffers, { ...opts, soloTrackId: t.id });
    out.push({ track: t, buffer });
  }
  return out;
}
