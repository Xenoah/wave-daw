// Native bridge client. Talks to the local WaveDAW Bridge (Rust) over
// WebSocket at ws://127.0.0.1:17890. JSON for control, binary for audio.
//
// Binary opcodes:
//  1 = process request:  u8 op, u8 flags(bit0 playing), u16 numMidi, u32 instance,
//      u32 seq, u32 frames, f64 songPosFrames, numMidi*{u32 off,u8 kind,u8 pitch,u8 vel,u8 pad},
//      f32*frames L, f32*frames R
//  2 = process response: u8 op, u8 pad, u16 pad, u32 instance, u32 seq, u32 frames, f32 L..., f32 R...
//  3 = ARA source upload chunk: u8 op, u8 ch, u16 pad, u32 instance, u32 sourceIdx, u32 startFrame, u32 frames, f32...
//  4 = parameterized process request: op1 bytes 0..23, u16 numParams, u16 pad,
//      MIDI records, numParams*{u16 pluginIndex,u16 pad,u32 off,u32 paramId,f64 normalized}, audio L/R

export interface BridgePluginInfo {
  id: string;
  path: string;
  name: string;
  vendor: string;
  category: string;
  isInstrument: boolean;
  hasAra: boolean;
}

export interface BridgeInstanceInfo { instance: number; hasEditor: boolean; }
export interface BridgeChainInfo {
  instance: number;
  latency: number;
  plugins: { index: number; latency: number; hasEditor: boolean }[];
}
export interface BridgeParameterInfo {
  id: number;
  title: string;
  units: string;
  defaultNormalized: number;
  stepCount: number;
  flags: number;
}
export interface BridgeParameterEvent {
  off: number;
  pluginIndex: number;
  paramId: number;
  value: number;
}

interface Pending { resolve(v: unknown): void; reject(e: Error): void; }

export type BridgeStatus = 'disconnected' | 'connecting' | 'connected';

const CHUNK = 512;

export class BridgeClient {
  ws: WebSocket | null = null;
  status: BridgeStatus = 'disconnected';
  onStatus: (s: BridgeStatus) => void = () => {};
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private procHandlers = new Map<number, (l: Float32Array, r: Float32Array, seq: number) => void>();
  private url: string;

  constructor(url = 'ws://127.0.0.1:17890') { this.url = url; }

  connect(): void {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
    this.setStatus('connecting');
    try {
      this.ws = new WebSocket(this.url);
    } catch {
      this.setStatus('disconnected');
      return;
    }
    this.ws.binaryType = 'arraybuffer';
    this.ws.onopen = () => this.setStatus('connected');
    this.ws.onclose = () => { this.failAll('bridge disconnected'); this.setStatus('disconnected'); };
    this.ws.onerror = () => { /* onclose follows */ };
    this.ws.onmessage = (e) => {
      if (typeof e.data === 'string') {
        const msg = JSON.parse(e.data);
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error));
          else p.resolve(msg.result);
        }
      } else {
        const v = new DataView(e.data as ArrayBuffer);
        if (v.getUint8(0) === 2) {
          const instance = v.getUint32(4, true);
          const seq = v.getUint32(8, true);
          const frames = v.getUint32(12, true);
          const l = new Float32Array(e.data as ArrayBuffer, 16, frames);
          const r = new Float32Array(e.data as ArrayBuffer, 16 + frames * 4, frames);
          this.procHandlers.get(instance)?.(l, r, seq);
        }
      }
    };
  }

  private setStatus(s: BridgeStatus) { this.status = s; this.onStatus(s); }

  private failAll(reason: string) {
    for (const [, p] of this.pending) p.reject(new Error(reason));
    this.pending.clear();
  }

  get connected(): boolean { return this.status === 'connected'; }

  rpc<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('bridge not connected'));
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`bridge rpc timeout: ${method}`));
      }, 120000);
    });
  }

  listPlugins(rescan = false): Promise<BridgePluginInfo[]> { return this.rpc('listPlugins', { rescan }); }
  createInstance(pluginId: string, sampleRate: number): Promise<BridgeInstanceInfo> {
    return this.rpc('createInstance', { pluginId, sampleRate, maxBlock: CHUNK });
  }
  createChain(pluginIds: string[], sampleRate: number): Promise<BridgeChainInfo> {
    return this.rpc('createChain', { pluginIds, sampleRate, maxBlock: CHUNK });
  }
  getChainState(instance: number): Promise<{ states: string[] }> { return this.rpc('getChainState', { instance }); }
  setChainState(instance: number, states: (string | null | undefined)[]): Promise<void> {
    return this.rpc('setChainState', { instance, states: states.map(s => s ?? null) });
  }
  setPluginBypass(instance: number, pluginIndex: number, bypass: boolean): Promise<void> {
    return this.rpc('setPluginBypass', { instance, pluginIndex, bypass });
  }
  getParameters(instance: number, pluginIndex = 0): Promise<BridgeParameterInfo[]> {
    return this.rpc('getParameters', { instance, pluginIndex });
  }
  destroyInstance(instance: number): Promise<void> { return this.rpc('destroyInstance', { instance }); }
  openEditor(instance: number, pluginIndex?: number): Promise<void> { return this.rpc('openEditor', { instance, pluginIndex }); }
  closeEditor(instance: number, pluginIndex?: number): Promise<void> { return this.rpc('closeEditor', { instance, pluginIndex }); }
  getState(instance: number, pluginIndex?: number): Promise<{ state: string }> { return this.rpc('getState', { instance, pluginIndex }); }
  setState(instance: number, state: string, pluginIndex?: number): Promise<void> { return this.rpc('setState', { instance, state, pluginIndex }); }

  // ---- ARA ----
  araCreate(pluginId: string, sampleRate: number): Promise<BridgeInstanceInfo> {
    return this.rpc('araCreate', { pluginId, sampleRate, maxBlock: CHUNK });
  }
  async araAddSource(instance: number, sourceId: string, name: string, sampleRate: number, channels: Float32Array[]): Promise<void> {
    const frames = channels[0].length;
    const idx = await this.rpc<number>('araAddSource', { instance, sourceId, name, sampleRate, channels: channels.length, frames });
    const CH_CHUNK = 262144;
    for (let c = 0; c < channels.length; c++) {
      for (let off = 0; off < frames; off += CH_CHUNK) {
        const n = Math.min(CH_CHUNK, frames - off);
        const buf = new ArrayBuffer(16 + n * 4);
        const v = new DataView(buf);
        v.setUint8(0, 3); v.setUint8(1, c);
        v.setUint32(4, instance, true);
        v.setUint32(8, idx, true);
        v.setUint32(12, off, true);
        new Float32Array(buf, 16, n).set(channels[c].subarray(off, off + n));
        this.ws!.send(buf);
      }
    }
    await this.rpc('araCommitSource', { instance, sourceIdx: idx });
  }
  araPlaceRegion(instance: number, sourceId: string, startSec: number, durationSec: number, offsetSec: number): Promise<number> {
    return this.rpc('araPlaceRegion', { instance, sourceId, startSec, durationSec, offsetSec });
  }
  araClearRegions(instance: number): Promise<void> { return this.rpc('araClearRegions', { instance }); }
  araArchive(instance: number): Promise<{ archive: string }> { return this.rpc('araArchive', { instance }); }
  araRestore(instance: number, archive: string): Promise<void> { return this.rpc('araRestore', { instance, archive }); }
  araNotes(instance: number, sourceId: string): Promise<{ notes: { start: number; duration: number; pitch: number }[] }> {
    return this.rpc('araNotes', { instance, sourceId });
  }

  // ---- realtime streaming ----

  onProcessResult(instance: number, fn: ((l: Float32Array, r: Float32Array, seq: number) => void) | null): void {
    if (fn) this.procHandlers.set(instance, fn);
    else this.procHandlers.delete(instance);
  }

  sendProcess(instance: number, seq: number, l: Float32Array, r: Float32Array,
    midi: { off: number; kind: number; pitch: number; vel: number }[],
    playing: boolean, songPosFrames: number, params: BridgeParameterEvent[] = []): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const frames = l.length;
    const midiEvents = midi.slice(0, 0xffff);
    const parameterEvents = params.slice(0, 0xffff);
    const parameterBytes = parameterEvents.length * 20;
    const headerBytes = parameterEvents.length ? 28 : 24;
    const buf = new ArrayBuffer(headerBytes + midiEvents.length * 8 + parameterBytes + frames * 8);
    const v = new DataView(buf);
    v.setUint8(0, parameterEvents.length ? 4 : 1);
    v.setUint8(1, playing ? 1 : 0);
    v.setUint16(2, midiEvents.length, true);
    v.setUint32(4, instance, true);
    v.setUint32(8, seq, true);
    v.setUint32(12, frames, true);
    v.setFloat64(16, songPosFrames, true);
    if (parameterEvents.length) v.setUint16(24, parameterEvents.length, true);
    let off = headerBytes;
    for (const m of midiEvents) {
      v.setUint32(off, m.off, true);
      v.setUint8(off + 4, m.kind); v.setUint8(off + 5, m.pitch); v.setUint8(off + 6, m.vel);
      off += 8;
    }
    for (const p of parameterEvents) {
      v.setUint16(off, p.pluginIndex, true);
      v.setUint32(off + 4, p.off, true);
      v.setUint32(off + 8, p.paramId, true);
      v.setFloat64(off + 12, Math.max(0, Math.min(1, p.value)), true);
      off += 20;
    }
    new Float32Array(buf, off, frames).set(l);
    new Float32Array(buf, off + frames * 4, frames).set(r);
    this.ws.send(buf);
  }
}

/**
 * Realtime audio node routed through the bridge with a jitter buffer.
 * Accumulates 128-frame worklet blocks into CHUNK-frame messages.
 */
export class BridgeTrackNode {
  node: AudioWorkletNode;
  instance: number;
  private client: BridgeClient;
  private ctx: AudioContext;
  private accL = new Float32Array(CHUNK);
  private accR = new Float32Array(CHUNK);
  private accFill = 0;
  private seq = 0;
  private streamStartCtxTime: number | null = null;
  private framesSent = 0;
  private midiQueue: { sample: number; kind: number; pitch: number; vel: number }[] = [];
  private paramQueue: { sample: number; pluginIndex: number; paramId: number; value: number }[] = [];
  /** transport info provider: returns [playing, songPosFrames at 'now'] */
  getTransport: () => [boolean, number] = () => [false, 0];
  readonly latencyFrames = 4096;

  constructor(ctx: AudioContext, client: BridgeClient, instance: number) {
    this.ctx = ctx; this.client = client; this.instance = instance;
    this.node = new AudioWorkletNode(ctx, 'bridge-io', {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
      processorOptions: { latencyFrames: this.latencyFrames, ringSec: 2 },
    });
    this.node.port.onmessage = (e) => {
      const d = e.data;
      if (d.cmd !== 'in') return;
      if (this.streamStartCtxTime === null) this.streamStartCtxTime = this.ctx.currentTime;
      this.pushBlock(d.l, d.r);
    };
    client.onProcessResult(instance, (l, r) => {
      this.node.port.postMessage({ cmd: 'out', l: l.slice(), r: r.slice() });
    });
  }

  /** Queue a MIDI event at an absolute AudioContext time. */
  noteEvent(on: boolean, pitch: number, vel: number, ctxTime: number): void {
    const sr = this.ctx.sampleRate;
    const t0 = this.streamStartCtxTime ?? this.ctx.currentTime;
    const sample = Math.max(this.framesSent, Math.round((ctxTime - t0) * sr));
    this.midiQueue.push({ sample, kind: on ? 1 : 0, pitch, vel: Math.round(vel * 127) });
    this.midiQueue.sort((a, b) => a.sample - b.sample);
  }

  /** Queue a normalized VST3 parameter change at an absolute AudioContext time. */
  parameterEvent(pluginIndex: number, paramId: number, value: number, ctxTime: number): void {
    const sr = this.ctx.sampleRate;
    const t0 = this.streamStartCtxTime ?? this.ctx.currentTime;
    const sample = Math.max(this.framesSent, Math.round((ctxTime - t0) * sr));
    this.paramQueue.push({ sample, pluginIndex, paramId, value: Math.max(0, Math.min(1, value)) });
    this.paramQueue.sort((a, b) => a.sample - b.sample);
  }

  private pushBlock(l: Float32Array, r: Float32Array): void {
    this.accL.set(l, this.accFill);
    this.accR.set(r, this.accFill);
    this.accFill += l.length;
    if (this.accFill >= CHUNK) {
      const start = this.framesSent;
      const end = start + CHUNK;
      const midi: { off: number; kind: number; pitch: number; vel: number }[] = [];
      while (this.midiQueue.length && this.midiQueue[0].sample < end) {
        const m = this.midiQueue.shift()!;
        midi.push({ off: Math.max(0, m.sample - start), kind: m.kind, pitch: m.pitch, vel: m.vel });
      }
      const params: BridgeParameterEvent[] = [];
      while (this.paramQueue.length && this.paramQueue[0].sample < end) {
        const p = this.paramQueue.shift()!;
        params.push({ off: Math.max(0, p.sample - start), pluginIndex: p.pluginIndex, paramId: p.paramId, value: p.value });
      }
      const [playing, songPos] = this.getTransport();
      this.client.sendProcess(this.instance, this.seq++, this.accL, this.accR, midi, playing, songPos + this.latencyFrames, params);
      this.framesSent = end;
      this.accFill = 0;
    }
  }

  dispose(): void {
    this.client.onProcessResult(this.instance, null);
    this.node.port.postMessage({ cmd: 'reset' });
    try { this.node.disconnect(); } catch { /* noop */ }
  }
}

/** Offline bake: pump audio/MIDI through a fresh instance as fast as possible. */
export async function bridgeBake(
  client: BridgeClient,
  slots: { pluginId: string; state?: string; bypass: boolean }[],
  sampleRate: number,
  input: [Float32Array, Float32Array],
  notes: { pitch: number; velocity: number; startSec: number; endSec: number }[],
  parameterEvents: { sample: number; pluginIndex: number; paramId: number; value: number }[] = [],
): Promise<[Float32Array, Float32Array]> {
  const info = await client.createChain(slots.map(s => s.pluginId), sampleRate);
  try {
    if (slots.some(s => !!s.state)) await client.setChainState(info.instance, slots.map(s => s.state));
    for (let i = 0; i < slots.length; i++) if (slots[i].bypass) await client.setPluginBypass(info.instance, i, true);
    const frames = input[0].length;
    const outL = new Float32Array(frames);
    const outR = new Float32Array(frames);
    const events = notes.flatMap(n => [
      { sample: Math.round(n.startSec * sampleRate), kind: 1, pitch: n.pitch, vel: Math.round(n.velocity * 127) },
      { sample: Math.round(n.endSec * sampleRate), kind: 0, pitch: n.pitch, vel: 0 },
    ]).sort((a, b) => a.sample - b.sample);
    const automated = [...parameterEvents].sort((a, b) => a.sample - b.sample);
    let evIdx = 0;
    let paramIdx = 0;
    let received = 0;
    let resolveDone: () => void; const done = new Promise<void>(res => { resolveDone = res; });
    client.onProcessResult(info.instance, (l, r) => {
      const n = Math.min(l.length, frames - received);
      outL.set(l.subarray(0, n), received);
      outR.set(r.subarray(0, n), received);
      received += n;
      if (received >= frames) resolveDone();
    });
    const inflight = { count: 0 };
    for (let off = 0, seq = 0; off < frames; off += CHUNK, seq++) {
      const n = Math.min(CHUNK, frames - off);
      const l = new Float32Array(CHUNK); l.set(input[0].subarray(off, off + n));
      const r = new Float32Array(CHUNK); r.set(input[1].subarray(off, off + n));
      const midi: { off: number; kind: number; pitch: number; vel: number }[] = [];
      while (evIdx < events.length && events[evIdx].sample < off + CHUNK) {
        const m = events[evIdx++];
        midi.push({ off: Math.max(0, m.sample - off), kind: m.kind, pitch: m.pitch, vel: m.vel });
      }
      while (paramIdx < automated.length && automated[paramIdx].sample < off) paramIdx++;
      const params: BridgeParameterEvent[] = [];
      while (paramIdx < automated.length && automated[paramIdx].sample < off + CHUNK) {
        const p = automated[paramIdx++];
        params.push({ off: p.sample - off, pluginIndex: p.pluginIndex, paramId: p.paramId, value: p.value });
      }
      client.sendProcess(info.instance, seq, l, r, midi, true, off, params);
      inflight.count++;
      if (inflight.count % 64 === 0) await new Promise(res => setTimeout(res, 0)); // let ws drain
    }
    await Promise.race([done, new Promise<void>((_, rej) => setTimeout(() => rej(new Error('bridge bake timeout')), 180000))]);
    client.onProcessResult(info.instance, null);
    return [outL, outR];
  } finally {
    void client.destroyInstance(info.instance).catch(() => { /* noop */ });
  }
}
