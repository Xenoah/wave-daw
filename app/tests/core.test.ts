import { describe, it, expect } from 'vitest';
import {
  defaultProject, defaultTrack, serializeProject, deserializeProject,
  beatsToSeconds, secondsToBeats, clipEndBeat, laneValueAt, projectLengthBeats, uid,
} from '../src/model';
import type { AudioClip, MidiClip, AutomationLane } from '../src/model';
import { encodeWav, decodeWav } from '../src/wav';

describe('model', () => {
  it('serializes and deserializes a project round-trip', () => {
    const p = defaultProject();
    p.bpm = 137;
    const t = defaultTrack('midi', 0);
    const clip: MidiClip = { id: uid(), kind: 'midi', start: 4, length: 8, name: 'x', notes: [{ id: uid(), pitch: 60, start: 0, length: 1, velocity: 0.8 }] };
    t.clips.push(clip);
    p.tracks.push(t);
    const p2 = deserializeProject(serializeProject(p));
    expect(p2.bpm).toBe(137);
    expect(p2.tracks[p2.tracks.length - 1].clips[0].kind).toBe('midi');
    expect((p2.tracks[p2.tracks.length - 1].clips[0] as MidiClip).notes[0].pitch).toBe(60);
  });

  it('rejects invalid project json', () => {
    expect(() => deserializeProject('{"nope":true}')).toThrow();
  });

  it('adds defaults for missing fields (forward compat)', () => {
    const p = defaultProject();
    const raw = JSON.parse(serializeProject(p));
    for (const t of raw.tracks) { delete t.automation; delete t.bridgeSlots; delete t.bridgeSlot; delete t.araSlot; }
    const p2 = deserializeProject(JSON.stringify(raw));
    expect(p2.tracks[0].automation).toEqual([]);
    expect(p2.tracks[0].bridgeSlots).toEqual([]);
  });

  it('migrates a v2 single bridge slot to a v3 plugin chain', () => {
    const raw = JSON.parse(serializeProject(defaultProject()));
    delete raw.tracks[0].bridgeSlots;
    raw.tracks[0].bridgeSlot = { id: 'slot-1', pluginId: 'plugin', name: 'Legacy VST', kind: 'instrument', bypass: false };
    raw.version = 2;
    const p = deserializeProject(JSON.stringify(raw));
    expect(p.version).toBe(3);
    expect(p.tracks[0].bridgeSlots).toHaveLength(1);
    expect(p.tracks[0].bridgeSlots[0].name).toBe('Legacy VST');
    expect('bridgeSlot' in p.tracks[0]).toBe(false);
  });

  it('beat/second conversions are inverse', () => {
    expect(secondsToBeats(beatsToSeconds(7.35, 128), 128)).toBeCloseTo(7.35, 10);
  });

  it('computes clip end beats for audio clips from duration', () => {
    const c: AudioClip = { id: 'a', kind: 'audio', start: 4, fileId: 'f', offset: 0, duration: 2, fadeIn: 0, fadeOut: 0, gain: 1, name: '' };
    // 2 seconds at 120bpm = 4 beats
    expect(clipEndBeat(c, 120)).toBeCloseTo(8);
  });

  it('projectLengthBeats covers the last clip', () => {
    const p = defaultProject();
    const mc: MidiClip = { id: uid(), kind: 'midi', start: 30, length: 4, name: '', notes: [] };
    p.tracks[0].clips.push(mc);
    expect(projectLengthBeats(p)).toBeGreaterThanOrEqual(34);
  });
});

describe('automation interpolation', () => {
  const lane: AutomationLane = {
    id: 'l', param: 'gain', enabled: true,
    points: [{ beat: 0, value: 0 }, { beat: 4, value: 1 }, { beat: 8, value: 0.5 }],
  };
  it('interpolates linearly between points', () => {
    expect(laneValueAt(lane, 2)).toBeCloseTo(0.5);
    expect(laneValueAt(lane, 6)).toBeCloseTo(0.75);
  });
  it('clamps outside the range', () => {
    expect(laneValueAt(lane, -1)).toBe(0);
    expect(laneValueAt(lane, 100)).toBe(0.5);
  });
  it('returns null for empty lanes', () => {
    expect(laneValueAt({ id: 'x', param: 'gain', enabled: true, points: [] }, 0)).toBeNull();
  });
});

describe('wav codec', () => {
  it('round-trips 16-bit PCM within quantization error', () => {
    const n = 1000;
    const l = new Float32Array(n), r = new Float32Array(n);
    for (let i = 0; i < n; i++) { l[i] = Math.sin(i / 20) * 0.8; r[i] = Math.cos(i / 15) * 0.5; }
    const wav = encodeWav([l, r], 44100);
    const dec = decodeWav(wav);
    expect(dec.sampleRate).toBe(44100);
    expect(dec.channels.length).toBe(2);
    expect(dec.channels[0].length).toBe(n);
    for (let i = 0; i < n; i += 37) {
      expect(Math.abs(dec.channels[0][i] - l[i])).toBeLessThan(2 / 32768);
      expect(Math.abs(dec.channels[1][i] - r[i])).toBeLessThan(2 / 32768);
    }
  });

  it('round-trips float32 exactly', () => {
    const l = new Float32Array([0.1, -0.9, 0.5, 1.2, -1.4]);
    const dec = decodeWav(encodeWav([l], 48000, true));
    expect(Array.from(dec.channels[0])).toEqual(Array.from(l));
  });

  it('rejects garbage', () => {
    expect(() => decodeWav(new ArrayBuffer(10))).toThrow();
  });
});
