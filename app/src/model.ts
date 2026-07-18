// WaveDAW project data model. All time positions are in beats unless noted.

export type Id = string;

export function uid(): Id {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

export interface Note {
  id: Id;
  pitch: number;      // MIDI note number 0..127
  start: number;      // beats, relative to clip start
  length: number;     // beats
  velocity: number;   // 0..1
}

export interface MidiClip {
  id: Id;
  kind: 'midi';
  start: number;      // beats, on timeline
  length: number;     // beats
  notes: Note[];
  name: string;
}

export interface AudioClip {
  id: Id;
  kind: 'audio';
  start: number;      // beats, on timeline
  fileId: Id;         // reference into project.audioFiles
  offset: number;     // seconds into source file
  duration: number;   // seconds of source played
  fadeIn: number;     // seconds
  fadeOut: number;    // seconds
  gain: number;       // linear
  name: string;
}

export type Clip = MidiClip | AudioClip;

export interface AudioFileMeta {
  id: Id;
  name: string;
  sampleRate: number;
  channels: number;
  length: number;     // frames
}

export interface SynthParams {
  wave1: OscillatorType;
  wave2: OscillatorType;
  osc2Detune: number;   // cents
  osc2Mix: number;      // 0..1
  sub: number;          // sub osc level 0..1
  cutoff: number;       // Hz
  resonance: number;    // Q
  filterEnv: number;    // 0..1 env amount toward cutoff*8
  attack: number; decay: number; sustain: number; release: number; // seconds / level
  glide: number;        // seconds
  gain: number;
}

export function defaultSynth(): SynthParams {
  return {
    wave1: 'sawtooth', wave2: 'square', osc2Detune: 7, osc2Mix: 0.4, sub: 0.25,
    cutoff: 2200, resonance: 1.2, filterEnv: 0.45,
    attack: 0.005, decay: 0.18, sustain: 0.7, release: 0.25, glide: 0, gain: 0.6,
  };
}

export interface EqParams { enabled: boolean; lowGain: number; midGain: number; midFreq: number; highGain: number; }
export interface CompParams { enabled: boolean; threshold: number; ratio: number; attack: number; release: number; makeup: number; }
export interface DelayParams { enabled: boolean; time: number; sync: boolean; division: number; feedback: number; mix: number; }
export interface ReverbParams { enabled: boolean; size: number; damp: number; mix: number; }

export interface FxChain {
  eq: EqParams;
  comp: CompParams;
  delay: DelayParams;
  reverb: ReverbParams;
}

export function defaultFx(): FxChain {
  return {
    eq: { enabled: false, lowGain: 0, midGain: 0, midFreq: 900, highGain: 0 },
    comp: { enabled: false, threshold: -20, ratio: 4, attack: 0.01, release: 0.2, makeup: 0 },
    delay: { enabled: false, time: 0.3, sync: true, division: 0.5, feedback: 0.35, mix: 0.25 },
    reverb: { enabled: false, size: 0.5, damp: 0.4, mix: 0.2 },
  };
}

// Automatable parameter ids
export type BuiltInAutoParam =
  | 'gain' | 'pan'
  | 'eq.low' | 'eq.mid' | 'eq.high'
  | 'delay.mix' | 'delay.feedback'
  | 'reverb.mix'
  | 'synth.cutoff';

/** VST parameter lanes use the stable project slot id, not the chain index. */
export type VstAutoParam = `vst:${string}:${number}`;
export type AutoParam = BuiltInAutoParam | VstAutoParam;

export interface AutoParamDescriptor { id: AutoParam; label: string; min: number; max: number; def: number; midiOnly?: boolean }

export const AUTO_PARAMS: AutoParamDescriptor[] = [
  { id: 'gain', label: 'Volume', min: 0, max: 1.5, def: 0.8 },
  { id: 'pan', label: 'Pan', min: -1, max: 1, def: 0 },
  { id: 'eq.low', label: 'EQ Low dB', min: -18, max: 18, def: 0 },
  { id: 'eq.mid', label: 'EQ Mid dB', min: -18, max: 18, def: 0 },
  { id: 'eq.high', label: 'EQ High dB', min: -18, max: 18, def: 0 },
  { id: 'delay.mix', label: 'Delay Mix', min: 0, max: 1, def: 0.25 },
  { id: 'delay.feedback', label: 'Delay FB', min: 0, max: 0.95, def: 0.35 },
  { id: 'reverb.mix', label: 'Reverb Mix', min: 0, max: 1, def: 0.2 },
  { id: 'synth.cutoff', label: 'Synth Cutoff', min: 40, max: 16000, def: 2200, midiOnly: true },
];

export interface AutoPoint { beat: number; value: number; }

export interface AutomationLane {
  id: Id;
  param: AutoParam;
  points: AutoPoint[];  // sorted by beat
  enabled: boolean;
}

export interface BridgePluginSlot {
  id: Id;
  pluginId: string;       // bridge-side plugin identity (path|classIndex)
  name: string;
  kind: 'instrument' | 'fx';
  state?: string;         // base64 plugin state (component+controller)
  bypass: boolean;
  parameters?: BridgeParameterInfo[];
}

export interface BridgeParameterInfo {
  id: number;
  title: string;
  units: string;
  defaultNormalized: number;
  stepCount: number;
  flags: number;
}

export interface AraSlot {
  id: Id;
  pluginId: string;
  name: string;
  archive?: string;       // base64 ARA document archive
  // per audio-clip persistent source ids are derived from clip fileId
}

export interface Track {
  id: Id;
  name: string;
  kind: 'audio' | 'midi';
  color: string;
  gain: number;           // linear 0..1.5
  pan: number;            // -1..1
  mute: boolean;
  solo: boolean;
  armed: boolean;
  monitor: boolean;
  clips: Clip[];
  fx: FxChain;
  synth: SynthParams;     // used when kind==='midi'
  automation: AutomationLane[];
  bridgeSlots: BridgePluginSlot[];      // VST3 chain (instrument first, followed by zero or more effects)
  /** @deprecated v2 project migration input; new projects persist bridgeSlots. */
  bridgeSlot?: BridgePluginSlot | null;
  araSlot: AraSlot | null;              // ARA plugin bound to this audio track
}

export interface Project {
  id: Id;
  name: string;
  version: 3;
  bpm: number;
  timeSigNum: number;
  timeSigDen: number;
  loopStart: number;      // beats
  loopEnd: number;
  loopEnabled: boolean;
  snap: number;           // beats (0 = off)
  masterGain: number;
  masterFx: FxChain;
  tracks: Track[];
  audioFiles: AudioFileMeta[];
  modified: number;       // epoch ms
}

export function defaultTrack(kind: 'audio' | 'midi', index: number): Track {
  const colors = ['#4f9cf0', '#e0a34a', '#5fbf7a', '#c96bd6', '#e05c5c', '#4ecdc4', '#d6c94b', '#8a7ff0'];
  return {
    id: uid(),
    name: (kind === 'midi' ? 'Synth ' : 'Audio ') + (index + 1),
    kind,
    color: colors[index % colors.length],
    gain: 0.8, pan: 0, mute: false, solo: false, armed: false, monitor: false,
    clips: [],
    fx: defaultFx(),
    synth: defaultSynth(),
    automation: [],
    bridgeSlots: [],
    araSlot: null,
  };
}

export function defaultProject(): Project {
  return {
    id: uid(),
    name: 'Untitled',
    version: 3,
    bpm: 120,
    timeSigNum: 4,
    timeSigDen: 4,
    loopStart: 0, loopEnd: 8, loopEnabled: false,
    snap: 0.25,
    masterGain: 0.9,
    masterFx: defaultFx(),
    tracks: [defaultTrack('midi', 0), defaultTrack('audio', 1)],
    audioFiles: [],
    modified: Date.now(),
  };
}

export function beatsToSeconds(beats: number, bpm: number): number { return (beats * 60) / bpm; }
export function secondsToBeats(sec: number, bpm: number): number { return (sec * bpm) / 60; }

export function clipEndBeat(clip: Clip, bpm: number): number {
  if (clip.kind === 'midi') return clip.start + clip.length;
  return clip.start + secondsToBeats(clip.duration, bpm);
}

export function projectLengthBeats(p: Project): number {
  let end = 16;
  for (const t of p.tracks) for (const c of t.clips) end = Math.max(end, clipEndBeat(c, p.bpm));
  return end;
}

export function laneValueAt(lane: AutomationLane, beat: number): number | null {
  const pts = lane.points;
  if (!pts.length) return null;
  if (beat <= pts[0].beat) return pts[0].value;
  if (beat >= pts[pts.length - 1].beat) return pts[pts.length - 1].value;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    if (beat >= a.beat && beat <= b.beat) {
      const t = b.beat === a.beat ? 0 : (beat - a.beat) / (b.beat - a.beat);
      return a.value + (b.value - a.value) * t;
    }
  }
  return pts[pts.length - 1].value;
}

export function vstAutoParam(slotId: string, parameterId: number): VstAutoParam {
  return `vst:${slotId}:${parameterId}`;
}

export function parseVstAutoParam(param: AutoParam): { slotId: string; parameterId: number } | null {
  if (!param.startsWith('vst:')) return null;
  const lastColon = param.lastIndexOf(':');
  if (lastColon <= 4) return null;
  const parameterId = Number(param.slice(lastColon + 1));
  if (!Number.isInteger(parameterId) || parameterId < 0 || parameterId > 0xffff_ffff) return null;
  return { slotId: param.slice(4, lastColon), parameterId };
}

export function autoParamRange(param: AutoParam, track?: Track): AutoParamDescriptor {
  const builtIn = AUTO_PARAMS.find(a => a.id === param);
  if (builtIn) return builtIn;
  const vst = parseVstAutoParam(param);
  const slot = vst ? track?.bridgeSlots.find(s => s.id === vst.slotId) : undefined;
  const info = vst ? slot?.parameters?.find(p => p.id === vst.parameterId) : undefined;
  return {
    id: param,
    label: slot && info ? `${slot.name} · ${info.title}${info.units ? ` (${info.units})` : ''}` : 'VST Parameter',
    min: 0,
    max: 1,
    def: info?.defaultNormalized ?? 0,
  };
}

// ---- Serialization (structure is already JSON-safe) ----

export function serializeProject(p: Project): string {
  return JSON.stringify(p);
}

export function deserializeProject(json: string): Project {
  const p = JSON.parse(json) as Project;
  if (typeof p.bpm !== 'number' || !Array.isArray(p.tracks)) throw new Error('Invalid project file');
  // migrate/defaults for forward-compat
  for (const t of p.tracks) {
    t.fx ??= defaultFx();
    t.synth ??= defaultSynth();
    t.automation ??= [];
    t.bridgeSlots ??= t.bridgeSlot ? [t.bridgeSlot] : [];
    delete t.bridgeSlot;
    t.araSlot ??= null;
    t.monitor ??= false;
  }
  p.audioFiles ??= [];
  p.masterFx ??= defaultFx();
  p.snap ??= 0.25;
  p.version = 3;
  return p;
}
