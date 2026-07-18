// Realtime audio engine: graph management, transport with lookahead scheduling,
// looping, automation, recording and metronome.

import type { Project, Track, AudioClip, MidiClip, AutoParam } from '../model';
import { beatsToSeconds, laneValueAt, clipEndBeat, parseVstAutoParam } from '../model';
import { createFxChain, applyFxParams, updateReverbIr, type FxNodes } from './fx';
import { scheduleNote, type VoiceHandle } from './synth';

export interface TrackNodes {
  clipBus: GainNode;        // clips / live input feed here
  preFx: GainNode;          // after optional bridge FX
  fx: FxNodes;
  gain: GainNode;
  panner: StereoPannerNode;
  analyser: AnalyserNode;
  bridgeNode: AudioNode | null; // externally managed bridge processing node
}

export interface ExternalAudioRoute { input: AudioNode; output: AudioNode }

interface ScheduledSource { node: AudioBufferSourceNode; gain: GainNode; }

export interface EngineCallbacks {
  /** Called to (re)create a bridge audio node for a track, or null when none. */
  createBridgeNode?(track: Track): AudioNode | ExternalAudioRoute | null;
  /** MIDI events for bridge instrument tracks (time = AudioContext time). */
  sendBridgeNote?(track: Track, on: boolean, pitch: number, velocity: number, time: number): void;
  /** Normalized VST3 parameter event for one plugin in the track chain. */
  sendBridgeParam?(track: Track, slotId: string, parameterId: number, value: number, time: number): void;
  onStop?(): void;
}

const LOOKAHEAD_S = 0.15;
const TICK_MS = 40;

interface OutputClock {
  currentTime: number;
  outputLatency?: number;
  getOutputTimestamp?: () => { contextTime?: number; performanceTime?: number };
}

/**
 * Estimate the AudioContext time that is reaching the output device now.
 * `currentTime` can lead audible output by the device buffer, which makes a
 * canvas playhead look progressively detached from what the user hears.
 */
export function audibleContextTime(
  ctx: OutputClock,
  performanceNowMs = typeof performance === 'undefined' ? 0 : performance.now(),
): number {
  try {
    const stamp = ctx.getOutputTimestamp?.();
    const contextTime = stamp?.contextTime;
    const performanceTime = stamp?.performanceTime;
    if (typeof contextTime === 'number' && Number.isFinite(contextTime)
      && typeof performanceTime === 'number' && Number.isFinite(performanceTime)) {
      const elapsed = Math.max(0, (performanceNowMs - performanceTime) / 1000);
      return Math.max(0, Math.min(ctx.currentTime, contextTime + elapsed));
    }
  } catch { /* fall through to the latency estimate */ }
  const latency = Number.isFinite(ctx.outputLatency) ? Math.max(0, ctx.outputLatency ?? 0) : 0;
  return Math.max(0, ctx.currentTime - latency);
}

export class Engine {
  ctx: AudioContext;
  project: Project;
  buffers = new Map<string, AudioBuffer>();
  tracks = new Map<string, TrackNodes>();
  masterFx!: FxNodes;
  masterGain!: GainNode;
  masterAnalyser!: AnalyserNode;
  cb: EngineCallbacks;

  playing = false;
  private startTime = 0;      // ctx time when playback started
  private startBeat = 0;
  private schedBeat = 0;      // next beat to schedule (song position)
  private schedTime = 0;      // ctx time of schedBeat
  private timer: number | null = null;
  private playRequest = 0;    // invalidates stale async resume/play operations
  private sources: ScheduledSource[] = [];
  private voices: VoiceHandle[] = [];
  private liveVoices = new Map<number, VoiceHandle>();
  metronome = false;

  // recording
  private mediaStream: MediaStream | null = null;
  private recNode: AudioWorkletNode | null = null;
  private recChunks: Float32Array[][] = [];
  private recSourceNode: MediaStreamAudioSourceNode | null = null;
  recording = false;
  recStartBeat = 0;
  private workletReady: Promise<void> | null = null;

  constructor(project: Project, cb: EngineCallbacks = {}) {
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    this.project = project;
    this.cb = cb;
    this.buildMaster();
    this.rebuildTracks();
  }

  private buildMaster() {
    this.masterFx = createFxChain(this.ctx, this.project.masterFx, this.project.bpm);
    updateReverbIr(this.masterFx, this.ctx, this.project.masterFx.reverb.size, this.project.masterFx.reverb.damp);
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.project.masterGain;
    this.masterAnalyser = this.ctx.createAnalyser();
    this.masterAnalyser.fftSize = 2048;
    this.masterFx.output.connect(this.masterGain);
    this.masterGain.connect(this.masterAnalyser);
    this.masterAnalyser.connect(this.ctx.destination);
  }

  /** Full rebuild of per-track node graphs (call after structural changes). */
  rebuildTracks() {
    for (const [, n] of this.tracks) {
      try { n.clipBus.disconnect(); n.panner.disconnect(); n.fx.output.disconnect(); } catch { /* noop */ }
    }
    this.tracks.clear();
    for (const t of this.project.tracks) this.buildTrack(t);
  }

  private buildTrack(t: Track) {
    const clipBus = this.ctx.createGain();
    if (t.araSlot) clipBus.gain.value = 0; // ARA renderer supplies the clip audio
    const preFx = this.ctx.createGain();
    const fx = createFxChain(this.ctx, t.fx, this.project.bpm);
    updateReverbIr(fx, this.ctx, t.fx.reverb.size, t.fx.reverb.damp);
    const gain = this.ctx.createGain(); gain.gain.value = t.gain;
    const panner = this.ctx.createStereoPanner(); panner.pan.value = t.pan;
    const analyser = this.ctx.createAnalyser(); analyser.fftSize = 1024;

    let bridgeNode: AudioNode | null = null;
    const bridgeRoute = (t.bridgeSlots.length || t.araSlot) && this.cb.createBridgeNode ? this.cb.createBridgeNode(t) : null;
    if (bridgeRoute) {
      const input = 'input' in bridgeRoute ? bridgeRoute.input : bridgeRoute;
      const output = 'output' in bridgeRoute ? bridgeRoute.output : bridgeRoute;
      clipBus.connect(input); output.connect(preFx); bridgeNode = output;
    } else {
      clipBus.connect(preFx);
    }
    preFx.connect(fx.input);
    fx.output.connect(gain); gain.connect(panner); panner.connect(analyser);
    analyser.connect(this.masterFx.input);

    const nodes: TrackNodes = { clipBus, preFx, fx, gain, panner, analyser, bridgeNode };
    this.tracks.set(t.id, nodes);
    this.applyTrackMix(t);
    return nodes;
  }

  /** Apply mixer params (gain/pan/mute/solo/fx) without rebuilding. */
  applyTrackMix(t: Track) {
    const n = this.tracks.get(t.id); if (!n) return;
    const anySolo = this.project.tracks.some(x => x.solo);
    const audible = !t.mute && (!anySolo || t.solo);
    n.gain.gain.setTargetAtTime(audible ? t.gain : 0, this.ctx.currentTime, 0.01);
    n.panner.pan.setTargetAtTime(t.pan, this.ctx.currentTime, 0.01);
    applyFxParams(n.fx, t.fx, this.project.bpm, this.ctx);
  }

  applyAllMix() {
    for (const t of this.project.tracks) this.applyTrackMix(t);
    applyFxParams(this.masterFx, this.project.masterFx, this.project.bpm, this.ctx);
    this.masterGain.gain.setTargetAtTime(this.project.masterGain, this.ctx.currentTime, 0.01);
  }

  refreshReverb(t: Track | null) {
    if (t) {
      const n = this.tracks.get(t.id); if (n) updateReverbIr(n.fx, this.ctx, t.fx.reverb.size, t.fx.reverb.damp);
    } else {
      updateReverbIr(this.masterFx, this.ctx, this.project.masterFx.reverb.size, this.project.masterFx.reverb.damp);
    }
  }

  setBuffer(fileId: string, buf: AudioBuffer) { this.buffers.set(fileId, buf); }

  // ---- transport ----

  playheadBeats(): number {
    if (!this.playing) return this.startBeat;
    const p = this.project;
    const bps = p.bpm / 60;
    // The 60 ms scheduling lead must not move the UI behind the requested
    // seek point, and the UI clock should follow audible rather than rendered
    // output when the browser exposes an output timestamp.
    const elapsed = Math.max(0, audibleContextTime(this.ctx) - this.startTime);
    let pos = this.startBeat + elapsed * bps;
    if (p.loopEnabled && p.loopEnd > p.loopStart && pos >= p.loopEnd) {
      const len = p.loopEnd - p.loopStart;
      pos = p.loopStart + ((pos - p.loopStart) % len);
    }
    return pos;
  }

  async play(fromBeat: number) {
    const request = ++this.playRequest;
    if (this.playing) this.clearScheduledPlayback();
    const p = this.project;
    this.playing = true;
    this.startBeat = Math.max(0, Number.isFinite(fromBeat) ? fromBeat : 0);
    this.startTime = this.ctx.currentTime + 0.06;
    try {
      await this.ctx.resume();
    } catch (err) {
      if (request === this.playRequest) this.playing = false;
      throw err;
    }
    // A newer seek/stop happened while resume() was pending. Starting this
    // stale request would make scheduled audio disagree with the UI position.
    if (request !== this.playRequest || !this.playing) return;
    this.startTime = this.ctx.currentTime + 0.06;
    this.schedBeat = this.startBeat;
    this.schedTime = this.startTime;
    // clips already sounding at fromBeat need partial scheduling
    this.scheduleOverlapping(this.startBeat, this.startTime);
    this.timer = window.setInterval(() => this.tick(), TICK_MS);
    this.tick();
  }

  stop() {
    const wasPlaying = this.playing;
    const stoppedAt = wasPlaying ? this.playheadBeats() : this.startBeat;
    ++this.playRequest;
    this.playing = false;
    this.clearScheduledPlayback();
    if (wasPlaying) this.startBeat = stoppedAt;
  }

  private clearScheduledPlayback() {
    if (this.timer !== null) { clearInterval(this.timer); this.timer = null; }
    for (const s of this.sources) { try { s.node.stop(); } catch { /* noop */ } try { s.gain.disconnect(); } catch { /* noop */ } }
    this.sources = [];
    for (const v of this.voices) v.stop(this.ctx.currentTime);
    this.voices = [];
    this.cb.onStop?.();
  }

  setPlayhead(beat: number) {
    const wasPlaying = this.playing;
    const target = Math.max(0, Number.isFinite(beat) ? beat : 0);
    if (wasPlaying) { this.stop(); void this.play(target); }
    else {
      ++this.playRequest;
      this.startBeat = target;
    }
  }

  private beatDurS(): number { return 60 / this.project.bpm; }

  /** Schedule audio clips overlapping `beat` (partial start). */
  private scheduleOverlapping(beat: number, time: number) {
    const p = this.project;
    for (const t of p.tracks) {
      if (t.kind !== 'audio') continue;
      for (const c of t.clips) {
        if (c.kind !== 'audio') continue;
        const endB = clipEndBeat(c, p.bpm);
        if (c.start < beat && endB > beat) {
          const skipSec = beatsToSeconds(beat - c.start, p.bpm);
          this.startAudioClip(t, c, time, skipSec);
        }
      }
    }
  }

  private tick() {
    if (!this.playing) return;
    const p = this.project;
    const bps = p.bpm / 60;
    const horizon = this.ctx.currentTime + LOOKAHEAD_S;
    let guard = 0;
    while (this.schedTime < horizon && guard++ < 64) {
      // window in beats [schedBeat, windowEnd)
      let windowEndB = this.schedBeat + (horizon - this.schedTime) * bps;
      let wrap = false;
      if (p.loopEnabled && p.loopEnd > p.loopStart && this.schedBeat < p.loopEnd && windowEndB >= p.loopEnd) {
        windowEndB = p.loopEnd; wrap = true;
      }
      this.scheduleWindow(this.schedBeat, windowEndB, this.schedTime);
      const advS = (windowEndB - this.schedBeat) / bps;
      this.schedTime += advS;
      this.schedBeat = windowEndB;
      if (wrap) {
        this.schedBeat = p.loopStart;
        this.scheduleOverlapping(p.loopStart, this.schedTime);
      } else if (!p.loopEnabled) {
        break;
      }
    }
  }

  private scheduleWindow(b0: number, b1: number, t0: number) {
    const p = this.project;
    const spb = this.beatDurS();
    const loopEndTime = p.loopEnabled && p.loopEnd > p.loopStart ? t0 + (p.loopEnd - b0) * spb : null;
    for (const t of p.tracks) {
      const lanes = t.automation.filter(l => l.enabled && l.points.length > 0);
      if (lanes.length) this.applyAutomationWindow(t, lanes, b0, b1, t0, spb);
      for (const c of t.clips) {
        if (c.kind === 'audio') {
          if (c.start >= b0 && c.start < b1) {
            this.startAudioClip(t, c, t0 + (c.start - b0) * spb, 0, loopEndTime);
          }
        } else {
          const mc = c as MidiClip;
          const cutLane = t.automation.find(l => l.enabled && l.param === 'synth.cutoff' && l.points.length);
          for (const n of mc.notes) {
            if (n.start < 0 || n.start >= mc.length) continue;
            const abs = mc.start + n.start;
            if (abs >= b0 && abs < b1) {
              const st = t0 + (abs - b0) * spb;
              let en: number | null = st + n.length * spb;
              if (loopEndTime !== null && en > loopEndTime) en = loopEndTime;
              this.triggerNote(t, n.pitch, n.velocity, st, en, cutLane ? laneValueAt(cutLane, abs) ?? undefined : undefined);
            }
          }
        }
      }
    }
    if (this.metronome) {
      for (let b = Math.ceil(b0 - 1e-9); b < b1; b++) {
        const time = t0 + (b - b0) * spb;
        this.click(time, (b % p.timeSigNum + p.timeSigNum) % p.timeSigNum === 0);
      }
    }
  }

  private triggerNote(t: Track, pitch: number, vel: number, start: number, stop: number | null, cutoff?: number) {
    const n = this.tracks.get(t.id); if (!n) return;
    if (t.bridgeSlots.some(s => s.kind === 'instrument' && !s.bypass) && this.cb.sendBridgeNote) {
      this.cb.sendBridgeNote(t, true, pitch, vel, start);
      if (stop !== null) this.cb.sendBridgeNote(t, false, pitch, vel, stop);
      return;
    }
    const v = scheduleNote(this.ctx, n.clipBus, t.synth, pitch, vel, start, stop, cutoff);
    this.voices.push(v);
    if (this.voices.length > 256) this.voices.splice(0, this.voices.length - 256);
  }

  /** Live note input (from UI keyboard / piano roll preview). */
  noteOn(t: Track, pitch: number, vel = 0.9) {
    void this.ctx.resume();
    const now = this.ctx.currentTime;
    if (t.bridgeSlots.some(s => s.kind === 'instrument' && !s.bypass) && this.cb.sendBridgeNote) { this.cb.sendBridgeNote(t, true, pitch, vel, now); return; }
    const n = this.tracks.get(t.id); if (!n) return;
    this.liveVoices.get(pitch)?.stop(now);
    this.liveVoices.set(pitch, scheduleNote(this.ctx, n.clipBus, t.synth, pitch, vel, now, null));
  }

  noteOff(t: Track, pitch: number) {
    const now = this.ctx.currentTime;
    if (t.bridgeSlots.some(s => s.kind === 'instrument' && !s.bypass) && this.cb.sendBridgeNote) { this.cb.sendBridgeNote(t, false, pitch, 0, now); return; }
    this.liveVoices.get(pitch)?.stop(now);
    this.liveVoices.delete(pitch);
  }

  private startAudioClip(t: Track, c: AudioClip, when: number, skipSec: number, stopAt: number | null = null) {
    const nodes = this.tracks.get(t.id); if (!nodes) return;
    const buf = this.buffers.get(c.fileId); if (!buf) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const g = this.ctx.createGain();
    src.connect(g); g.connect(nodes.clipBus);
    const dur = Math.max(0, c.duration - skipSec);
    if (dur <= 0) return;
    // fades
    const fin = Math.max(0, c.fadeIn - skipSec);
    const baseGain = c.gain;
    if (c.fadeIn > 0 && skipSec < c.fadeIn) {
      const startLevel = baseGain * (skipSec / c.fadeIn);
      g.gain.setValueAtTime(startLevel, when);
      g.gain.linearRampToValueAtTime(baseGain, when + fin);
    } else {
      g.gain.setValueAtTime(baseGain, when);
    }
    if (c.fadeOut > 0) {
      const foStart = when + dur - c.fadeOut;
      if (foStart > when) {
        g.gain.setValueAtTime(baseGain, foStart);
        g.gain.linearRampToValueAtTime(0, when + dur);
      }
    }
    src.start(when, c.offset + skipSec, dur);
    if (stopAt !== null && when + dur > stopAt) { try { src.stop(stopAt); } catch { /* noop */ } }
    this.sources.push({ node: src, gain: g });
    if (this.sources.length > 512) this.sources.splice(0, this.sources.length - 512);
  }

  private applyAutomationWindow(t: Track, lanes: import('../model').AutomationLane[], b0: number, b1: number, t0: number, spb: number) {
    const n = this.tracks.get(t.id); if (!n) return;
    const anySolo = this.project.tracks.some(x => x.solo);
    const audible = !t.mute && (!anySolo || t.solo);
    for (const lane of lanes) {
      const vst = parseVstAutoParam(lane.param);
      if (vst) {
        if (!this.cb.sendBridgeParam) continue;
        const steps = 8;
        for (let i = 0; i <= steps; i++) {
          const b = b0 + ((b1 - b0) * i) / steps;
          const v = laneValueAt(lane, b);
          if (v === null) continue;
          this.cb.sendBridgeParam(t, vst.slotId, vst.parameterId, Math.max(0, Math.min(1, v)), t0 + (b - b0) * spb);
        }
        continue;
      }
      const param = this.resolveParam(n, lane.param, t, audible);
      if (!param) continue;
      const steps = 8;
      for (let i = 0; i <= steps; i++) {
        const b = b0 + ((b1 - b0) * i) / steps;
        const v = laneValueAt(lane, b);
        if (v === null) continue;
        const time = t0 + (b - b0) * spb;
        const scaled = lane.param === 'gain' && !audible ? 0 : v;
        if (i === 0) param.setValueAtTime(scaled, time);
        else param.linearRampToValueAtTime(scaled, time);
      }
    }
  }

  private resolveParam(n: TrackNodes, id: AutoParam, _t: Track, _audible: boolean): AudioParam | null {
    switch (id) {
      case 'gain': return n.gain.gain;
      case 'pan': return n.panner.pan;
      case 'eq.low': return n.fx.eqLow.gain;
      case 'eq.mid': return n.fx.eqMid.gain;
      case 'eq.high': return n.fx.eqHigh.gain;
      case 'delay.mix': return n.fx.delayWet.gain;
      case 'delay.feedback': return n.fx.delayFb.gain;
      case 'reverb.mix': return n.fx.reverbWet.gain;
      case 'synth.cutoff': return null; // handled per-note
      default: return null; // VST parameters are forwarded through sendBridgeParam
    }
  }

  private click(time: number, accent: boolean) {
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.frequency.value = accent ? 1600 : 1000;
    g.gain.setValueAtTime(0.35, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.05);
    o.connect(g); g.connect(this.masterGain);
    o.start(time); o.stop(time + 0.06);
  }

  // ---- recording ----

  private async ensureWorklet(): Promise<void> {
    if (!this.workletReady) {
      this.workletReady = this.ctx.audioWorklet.addModule(new URL('../worklets/io-worklet.js', import.meta.url));
    }
    return this.workletReady;
  }

  async startRecording(monitorTrack: Track | null): Promise<void> {
    if (this.recording) return;
    await this.ensureWorklet();
    this.mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    await this.ctx.resume();
    this.recSourceNode = this.ctx.createMediaStreamSource(this.mediaStream);
    this.recNode = new AudioWorkletNode(this.ctx, 'recorder', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 2 });
    this.recChunks = [];
    this.recNode.port.onmessage = (e) => {
      const chans = e.data as Float32Array[];
      this.recChunks.push(chans);
    };
    this.recSourceNode.connect(this.recNode);
    if (monitorTrack) {
      const n = this.tracks.get(monitorTrack.id);
      if (n && monitorTrack.monitor) this.recNode.connect(n.clipBus);
      else this.silentSink(this.recNode);
    } else {
      this.silentSink(this.recNode);
    }
    this.recNode.port.postMessage({ cmd: 'start' });
    this.recording = true;
    this.recStartBeat = this.playheadBeats();
  }

  private silentSink(node: AudioNode) {
    const g = this.ctx.createGain(); g.gain.value = 0;
    node.connect(g); g.connect(this.ctx.destination);
  }

  stopRecording(): { channels: Float32Array[]; sampleRate: number } | null {
    if (!this.recording || !this.recNode) return null;
    this.recNode.port.postMessage({ cmd: 'stop' });
    this.recording = false;
    const chunks = this.recChunks;
    const nCh = chunks.length ? chunks[0].length : 1;
    const total = chunks.reduce((a, c) => a + c[0].length, 0);
    const channels = Array.from({ length: nCh }, () => new Float32Array(total));
    let off = 0;
    for (const c of chunks) {
      for (let i = 0; i < nCh; i++) channels[i].set(c[Math.min(i, c.length - 1)], off);
      off += c[0].length;
    }
    this.recNode.disconnect(); this.recSourceNode?.disconnect();
    this.mediaStream?.getTracks().forEach(tr => tr.stop());
    this.recNode = null; this.recSourceNode = null; this.mediaStream = null; this.recChunks = [];
    return total > 0 ? { channels, sampleRate: this.ctx.sampleRate } : null;
  }

  meterPeak(analyser: AnalyserNode, buf: Float32Array<ArrayBuffer>): number {
    analyser.getFloatTimeDomainData(buf);
    let peak = 0;
    for (let i = 0; i < buf.length; i++) { const a = Math.abs(buf[i]); if (a > peak) peak = a; }
    return peak;
  }

  async close() { this.stop(); await this.ctx.close(); }
}
