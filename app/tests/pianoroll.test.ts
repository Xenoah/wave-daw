import { describe, expect, it } from 'vitest';
import type { Note } from '../src/model';
import {
  copySelectedNotes,
  noteIdsInRect,
  pasteNotesWithinClip,
  selectionFromRect,
} from '../src/ui/pianoroll';

const notes: Note[] = [
  { id: 'a', pitch: 60, start: 1, length: 1, velocity: 0.5 },
  { id: 'b', pitch: 64, start: 2.5, length: 0.5, velocity: 0.8 },
  { id: 'c', pitch: 67, start: 5, length: 2, velocity: 1 },
];

describe('piano-roll selection', () => {
  it('selects every note intersecting a normalized rectangle', () => {
    expect(noteIdsInRect(notes, { start: 3, end: 1.5, pitchMin: 65, pitchMax: 59 }))
      .toEqual(new Set(['a', 'b']));
  });

  it('replaces normally and toggles against the gesture base with a modifier', () => {
    const base = new Set(['a', 'c']);
    const hits = new Set(['a', 'b']);
    expect(selectionFromRect(base, hits, false)).toEqual(new Set(['a', 'b']));
    expect(selectionFromRect(base, hits, true)).toEqual(new Set(['b', 'c']));
  });
});

describe('piano-roll copy and paste', () => {
  it('copies relative timing and pastes fresh ids at the requested anchor', () => {
    const copied = copySelectedNotes(notes, new Set(['a', 'b']));
    expect(copied.map(n => n.offset)).toEqual([0, 1.5]);
    let id = 0;
    const pasted = pasteNotesWithinClip(copied, 4, 8, () => `new-${++id}`);
    expect(pasted.map(n => ({ id: n.id, start: n.start, pitch: n.pitch }))).toEqual([
      { id: 'new-1', start: 4, pitch: 60 },
      { id: 'new-2', start: 5.5, pitch: 64 },
    ]);
  });

  it('shifts a phrase left when needed so every note remains inside the clip', () => {
    const copied = copySelectedNotes(notes, new Set(['a', 'c']));
    let id = 0;
    const pasted = pasteNotesWithinClip(copied, 7.5, 8, () => `fresh-${++id}`);
    expect(pasted[0].start).toBe(2);
    expect(Math.max(...pasted.map(n => n.start + n.length))).toBe(8);
    expect(pasted.every(n => n.start >= 0 && n.start + n.length <= 8)).toBe(true);
  });
});
