// Piano roll editor for MIDI clips: draw/move/resize/delete notes, velocity lane.

import type { App } from './app';
import { MidiClip, Note, uid } from '../model';
import { t as tr } from '../i18n';

const KEY_W = 64;
const NOTE_H = 12;
const VEL_H = 60;
const RULER_H = 18;
const PITCH_MAX = 108;
const PITCH_MIN = 21;

type Mode = 'none' | 'move' | 'resize' | 'velocity' | 'erase' | 'seek' | 'marquee';

export interface NoteSelectionRect {
  start: number;
  end: number;
  pitchMin: number;
  pitchMax: number;
}

export interface CopiedNote {
  offset: number;
  pitch: number;
  length: number;
  velocity: number;
}

/** Returns notes that intersect a beat/pitch selection rectangle. */
export function noteIdsInRect(notes: readonly Note[], rect: NoteSelectionRect): Set<string> {
  const start = Math.min(rect.start, rect.end);
  const end = Math.max(rect.start, rect.end);
  const pitchMin = Math.min(rect.pitchMin, rect.pitchMax);
  const pitchMax = Math.max(rect.pitchMin, rect.pitchMax);
  return new Set(notes
    .filter(n => n.start <= end && n.start + n.length >= start && n.pitch >= pitchMin && n.pitch <= pitchMax)
    .map(n => n.id));
}

/** Replaces the selection, or toggles every hit relative to a gesture's base selection. */
export function selectionFromRect(base: ReadonlySet<string>, hits: ReadonlySet<string>, toggle: boolean): Set<string> {
  if (!toggle) return new Set(hits);
  const result = new Set(base);
  for (const id of hits) result.has(id) ? result.delete(id) : result.add(id);
  return result;
}

export function copySelectedNotes(notes: readonly Note[], selected: ReadonlySet<string>): CopiedNote[] {
  const picked = notes.filter(n => selected.has(n.id)).sort((a, b) => a.start - b.start || a.pitch - b.pitch);
  if (!picked.length) return [];
  const firstStart = picked[0].start;
  return picked.map(n => ({ offset: n.start - firstStart, pitch: n.pitch, length: n.length, velocity: n.velocity }));
}

/** Creates fresh notes while keeping the entire copied phrase inside the destination clip. */
export function pasteNotesWithinClip(
  copied: readonly CopiedNote[], anchor: number, clipLength: number, makeId: () => string = uid,
): Note[] {
  if (!copied.length || clipLength <= 0) return [];
  const phraseEnd = Math.max(...copied.map(n => n.offset + n.length));
  const pasteAt = Math.max(0, Math.min(anchor, Math.max(0, clipLength - phraseEnd)));
  const pasted: Note[] = [];
  for (const n of copied) {
    const start = pasteAt + Math.max(0, n.offset);
    const length = Math.min(n.length, clipLength - start);
    if (start >= clipLength || length <= 0) continue;
    pasted.push({ id: makeId(), pitch: n.pitch, start, length, velocity: n.velocity });
  }
  return pasted;
}

interface NoteOrigin { start: number; length: number; pitch: number }
interface Marquee { x0: number; y0: number; x1: number; y1: number }

export class PianoRoll {
  private app: App;
  private wrap: HTMLElement;
  private cv: HTMLCanvasElement;
  private ov: HTMLCanvasElement;
  pxPerBeat = 80;
  scrollX = 0;                 // beats
  scrollY = (PITCH_MAX - 84) * NOTE_H; // start around C5
  private mode: Mode = 'none';
  private activeNote: Note | null = null;
  private dragStartX = 0; private dragStartY = 0;
  private origStart = 0; private origLen = 0; private origPitch = 0;
  private selected = new Set<string>();
  private selectionClipId: string | null = null;
  private noteOrigins = new Map<string, NoteOrigin>();
  private copiedNotes: CopiedNote[] = [];
  private marquee: Marquee | null = null;
  private marqueeBase = new Set<string>();
  private marqueeToggle = false;
  private marqueeMoved = false;
  private eraseUndoTaken = false;
  private previewPitch = -1;
  private computerKeyboardPitches = new Set<number>();

  constructor(app: App, wrap: HTMLElement) {
    this.app = app;
    this.wrap = wrap;
    this.cv = document.createElement('canvas'); this.cv.className = 'fill';
    this.ov = document.createElement('canvas'); this.ov.className = 'fill';
    wrap.append(this.cv, this.ov);
    new ResizeObserver(() => this.resize()).observe(wrap);

    this.ov.addEventListener('pointerdown', (e) => this.onDown(e));
    this.ov.addEventListener('pointermove', (e) => this.onMove(e));
    this.ov.addEventListener('pointerup', (e) => this.onUp(e));
    this.ov.addEventListener('contextmenu', (e) => e.preventDefault());
    this.ov.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    addEventListener('keydown', (e) => this.onKey(e));
  }

  private clip(): { clip: MidiClip; track: import('../model').Track } | null {
    if (!this.app.openMidiClipId) return null;
    const found = this.app.findClip(this.app.openMidiClipId);
    if (!found || found.clip.kind !== 'midi') return null;
    if (this.selectionClipId !== found.clip.id) {
      this.selected.clear();
      this.selectionClipId = found.clip.id;
    } else {
      const valid = new Set(found.clip.notes.map(n => n.id));
      for (const id of this.selected) if (!valid.has(id)) this.selected.delete(id);
    }
    return { clip: found.clip, track: found.track };
  }

  deleteSelected() {
    const ctx = this.clip(); if (!ctx) return;
    if (!this.selected.size) return;
    this.app.pushUndo();
    ctx.clip.notes = ctx.clip.notes.filter(n => !this.selected.has(n.id));
    this.selected.clear();
    this.app.markDirty();
    this.app.refresh();
  }

  setComputerKeyboardPitches(pitches: ReadonlySet<number>) {
    this.computerKeyboardPitches = new Set(pitches);
    if (this.app.bottomTab === 'piano') this.draw();
  }

  copySelected() {
    const ctx = this.clip(); if (!ctx) return;
    const copied = copySelectedNotes(ctx.clip.notes, this.selected);
    if (copied.length) this.copiedNotes = copied;
  }

  pasteCopied() {
    const ctx = this.clip(); if (!ctx || !this.copiedNotes.length) return;
    const relPlayhead = this.app.engine.playheadBeats() - ctx.clip.start;
    const anchor = this.snap(relPlayhead);
    const pasted = pasteNotesWithinClip(this.copiedNotes, anchor, ctx.clip.length);
    if (!pasted.length) return;
    this.app.pushUndo();
    ctx.clip.notes.push(...pasted);
    this.selected = new Set(pasted.map(n => n.id));
    this.app.markDirty();
    this.app.refresh();
  }

  private resize() {
    const dpr = devicePixelRatio || 1;
    for (const c of [this.cv, this.ov]) {
      c.width = this.wrap.clientWidth * dpr;
      c.height = this.wrap.clientHeight * dpr;
    }
    this.draw();
  }

  private beatToX(b: number) { return KEY_W + (b - this.scrollX) * this.pxPerBeat; }
  private xToBeat(x: number) { return this.scrollX + (x - KEY_W) / this.pxPerBeat; }
  private pitchToY(p: number) { return RULER_H + (PITCH_MAX - p) * NOTE_H - this.scrollY; }
  private yToPitch(y: number) { return PITCH_MAX - Math.floor((y - RULER_H + this.scrollY) / NOTE_H); }
  private gridH() { return this.wrap.clientHeight - VEL_H; }

  draw() {
    const dpr = devicePixelRatio || 1;
    const c = this.cv.getContext('2d')!;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = this.wrap.clientWidth, H = this.wrap.clientHeight;
    c.fillStyle = '#14161b'; c.fillRect(0, 0, W, H);
    const ctx = this.clip();
    if (!ctx) {
      c.fillStyle = '#7d8494'; c.font = '12px "Segoe UI"';
      c.fillText(tr('piano.openClip'), 20, 30);
      return;
    }
    const { clip, track } = ctx;
    const gridH = this.gridH();
    const p = this.app.project;

    // rows
    for (let pitch = PITCH_MIN; pitch <= PITCH_MAX; pitch++) {
      const y = this.pitchToY(pitch);
      if (y + NOTE_H < RULER_H || y > gridH) continue;
      const black = [1, 3, 6, 8, 10].includes(pitch % 12);
      c.fillStyle = black ? '#161920' : '#1a1e26';
      c.fillRect(KEY_W, y, W - KEY_W, NOTE_H);
      if (pitch % 12 === 0) {
        c.strokeStyle = '#2a2f3a';
        c.beginPath(); c.moveTo(KEY_W, y + NOTE_H); c.lineTo(W, y + NOTE_H); c.stroke();
      }
    }
    // grid lines
    const snap = p.snap || 0.25;
    const first = Math.floor(this.scrollX / snap) * snap;
    const lastBeat = this.xToBeat(W);
    for (let b = first; b <= lastBeat; b += snap) {
      const x = this.beatToX(b);
      if (x < KEY_W) continue;
      const isBeat = Math.abs(b - Math.round(b)) < 1e-9;
      const isBar = isBeat && Math.round(b) % p.timeSigNum === 0;
      c.strokeStyle = isBar ? '#39404f' : isBeat ? '#252a34' : '#1d2129';
      c.beginPath(); c.moveTo(x, RULER_H); c.lineTo(x, gridH); c.stroke();
    }
    // clip bounds
    const cx0 = this.beatToX(0), cx1 = this.beatToX(clip.length);
    c.fillStyle = 'rgba(0,0,0,0.35)';
    if (cx0 > KEY_W) c.fillRect(KEY_W, RULER_H, cx0 - KEY_W, gridH - RULER_H);
    if (cx1 < W) c.fillRect(cx1, RULER_H, W - cx1, gridH - RULER_H);

    // time ruler (click/drag to move the playhead)
    c.fillStyle = '#101216'; c.fillRect(KEY_W, 0, W - KEY_W, RULER_H);
    c.font = '9px Consolas, monospace';
    for (let b = Math.ceil(this.scrollX - 1e-9); b <= this.xToBeat(W); b++) {
      const x = this.beatToX(b);
      if (x < KEY_W) continue;
      const absBeat = clip.start + b;
      const isBar = ((absBeat % p.timeSigNum) + p.timeSigNum) % p.timeSigNum === 0;
      c.strokeStyle = isBar ? '#4a5163' : '#2a2f3a';
      c.beginPath(); c.moveTo(x, isBar ? 6 : 12); c.lineTo(x, RULER_H); c.stroke();
      if (isBar) {
        c.fillStyle = '#7d8494';
        c.fillText(String(Math.round(absBeat / p.timeSigNum) + 1), x + 3, 9);
      }
    }
    c.strokeStyle = '#0a0b0e';
    c.beginPath(); c.moveTo(KEY_W, RULER_H); c.lineTo(W, RULER_H); c.stroke();

    // notes
    for (const n of clip.notes) {
      const x = this.beatToX(n.start);
      const y = this.pitchToY(n.pitch);
      const w = Math.max(3, n.length * this.pxPerBeat - 1);
      if (y + NOTE_H < 0 || y > gridH || x + w < KEY_W || x > W) continue;
      const sel = this.selected.has(n.id);
      c.fillStyle = sel ? '#fff' : track.color;
      c.globalAlpha = 0.35 + n.velocity * 0.65;
      c.fillRect(x, y + 1, w, NOTE_H - 2);
      c.globalAlpha = 1;
      c.strokeStyle = sel ? '#fff' : '#0a0b0e';
      c.strokeRect(x + 0.5, y + 1.5, w - 1, NOTE_H - 3);
    }

    // velocity lane
    c.fillStyle = '#101216'; c.fillRect(0, gridH, W, VEL_H);
    c.strokeStyle = '#2a2f3a'; c.beginPath(); c.moveTo(0, gridH); c.lineTo(W, gridH); c.stroke();
    c.fillStyle = '#7d8494'; c.font = '9px "Segoe UI"'; c.fillText('VELOCITY', 6, gridH + 12);
    for (const n of clip.notes) {
      const x = this.beatToX(n.start);
      if (x < KEY_W || x > W) continue;
      const h = n.velocity * (VEL_H - 8);
      c.fillStyle = this.selected.has(n.id) ? '#fff' : track.color;
      c.fillRect(x, gridH + VEL_H - h - 2, 5, h);
    }

    // keys
    c.fillStyle = '#1e2129'; c.fillRect(0, 0, KEY_W, gridH);
    for (let pitch = PITCH_MIN; pitch <= PITCH_MAX; pitch++) {
      const y = this.pitchToY(pitch);
      if (y + NOTE_H < RULER_H || y > gridH) continue;
      const black = [1, 3, 6, 8, 10].includes(pitch % 12);
      const active = pitch === this.previewPitch || this.computerKeyboardPitches.has(pitch);
      c.fillStyle = active ? '#4f9cf0' : black ? '#232630' : '#d6dae2';
      c.fillRect(0, y + 1, black ? KEY_W * 0.6 : KEY_W - 4, NOTE_H - 1);
      if (pitch % 12 === 0) {
        c.fillStyle = black ? '#d6dae2' : '#3a4050';
        c.font = '9px Consolas';
        c.fillText('C' + (pitch / 12 - 1), KEY_W - 24, y + 10);
      }
    }
    this.drawPlayhead();
  }

  drawPlayhead() {
    const ctx = this.clip();
    const dpr = devicePixelRatio || 1;
    const c = this.ov.getContext('2d')!;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = this.wrap.clientWidth, H = this.wrap.clientHeight;
    c.clearRect(0, 0, W, H);
    if (!ctx) return;
    const rel = this.app.engine.playheadBeats() - ctx.clip.start;
    const x = this.beatToX(rel);
    if (x >= KEY_W && x <= W) {
      c.strokeStyle = '#e0a34a';
      c.beginPath(); c.moveTo(x, 0); c.lineTo(x, this.gridH()); c.stroke();
      c.fillStyle = '#e0a34a';
      c.beginPath(); c.moveTo(x - 5, 0); c.lineTo(x + 5, 0); c.lineTo(x, 8); c.closePath(); c.fill();
    }
    if (this.marquee) {
      const x0 = Math.min(this.marquee.x0, this.marquee.x1);
      const y0 = Math.min(this.marquee.y0, this.marquee.y1);
      const w = Math.abs(this.marquee.x1 - this.marquee.x0);
      const h = Math.abs(this.marquee.y1 - this.marquee.y0);
      c.fillStyle = 'rgba(79, 156, 240, 0.16)';
      c.fillRect(x0, y0, w, h);
      c.strokeStyle = '#7db9ff';
      c.setLineDash([4, 3]);
      c.strokeRect(x0 + 0.5, y0 + 0.5, Math.max(0, w - 1), Math.max(0, h - 1));
      c.setLineDash([]);
    }
  }

  private seekTo(x: number) {
    const ctx = this.clip(); if (!ctx) return;
    const abs = Math.max(0, this.app.snapBeat(ctx.clip.start + this.xToBeat(x)));
    this.app.engine.setPlayhead(abs);
    this.draw();
  }

  private noteAt(x: number, y: number, clip: MidiClip): Note | null {
    const b = this.xToBeat(x);
    const pitch = this.yToPitch(y);
    for (let i = clip.notes.length - 1; i >= 0; i--) {
      const n = clip.notes[i];
      if (n.pitch === pitch && b >= n.start && b <= n.start + n.length) return n;
    }
    return null;
  }

  private pos(e: MouseEvent) {
    const r = this.ov.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private snap(b: number): number {
    const s = this.app.project.snap;
    if (!s) return b;
    return Math.floor(b / s) * s;
  }

  private captureNoteOrigins(clip: MidiClip) {
    this.noteOrigins.clear();
    for (const n of clip.notes) {
      if (this.selected.has(n.id)) this.noteOrigins.set(n.id, { start: n.start, length: n.length, pitch: n.pitch });
    }
  }

  private updateMarqueeSelection(clip: MidiClip) {
    if (!this.marquee) return;
    const x0 = Math.max(KEY_W, this.marquee.x0);
    const x1 = Math.max(KEY_W, this.marquee.x1);
    const rect: NoteSelectionRect = {
      start: Math.max(0, Math.min(clip.length, this.xToBeat(x0))),
      end: Math.max(0, Math.min(clip.length, this.xToBeat(x1))),
      pitchMin: Math.max(PITCH_MIN, Math.min(PITCH_MAX, this.yToPitch(this.marquee.y0))),
      pitchMax: Math.max(PITCH_MIN, Math.min(PITCH_MAX, this.yToPitch(this.marquee.y1))),
    };
    this.selected = selectionFromRect(this.marqueeBase, noteIdsInRect(clip.notes, rect), this.marqueeToggle);
  }

  private addNoteAt(x: number, y: number, clip: MidiClip): Note | null {
    const defaultLength = this.app.project.snap || 0.25;
    const start = Math.max(0, Math.min(this.snap(this.xToBeat(x)), Math.max(0, clip.length - defaultLength)));
    const length = Math.min(defaultLength, clip.length - start);
    if (length <= 0) return null;
    const note: Note = {
      id: uid(),
      pitch: Math.max(PITCH_MIN, Math.min(PITCH_MAX, this.yToPitch(y))),
      start,
      length,
      velocity: 0.8,
    };
    this.app.pushUndo();
    clip.notes.push(note);
    this.selected.clear();
    this.selected.add(note.id);
    this.app.markDirty();
    return note;
  }

  private onDown(e: PointerEvent) {
    const ctx = this.clip(); if (!ctx) return;
    const { clip, track } = ctx;
    const { x, y } = this.pos(e);
    this.ov.setPointerCapture(e.pointerId);
    this.dragStartX = x; this.dragStartY = y;

    // time ruler: move playhead
    if (y < RULER_H && x >= KEY_W) {
      this.mode = 'seek';
      this.seekTo(x);
      return;
    }
    // key preview
    if (x < KEY_W && y >= RULER_H && y < this.gridH()) {
      this.previewPitch = this.yToPitch(y);
      this.app.engine.noteOn(track, this.previewPitch);
      this.mode = 'none';
      this.draw();
      return;
    }
    // velocity lane
    if (y >= this.gridH()) {
      this.mode = 'velocity';
      this.app.pushUndo();
      this.applyVelocity(x, y, clip);
      return;
    }

    const hit = this.noteAt(x, y, clip);
    if (e.button === 2) {
      // right-drag erase
      this.mode = 'erase';
      this.eraseUndoTaken = false;
      if (hit) {
        this.app.pushUndo(); this.eraseUndoTaken = true;
        clip.notes = clip.notes.filter(n => n !== hit); this.selected.delete(hit.id);
        this.app.markDirty(); this.draw();
      }
      return;
    }
    if (hit) {
      const toggle = e.shiftKey || e.ctrlKey || e.metaKey;
      if (toggle) {
        this.selected.has(hit.id) ? this.selected.delete(hit.id) : this.selected.add(hit.id);
        this.mode = 'none';
        this.activeNote = null;
        this.draw();
        return;
      }
      if (!this.selected.has(hit.id)) this.selected.clear();
      this.selected.add(hit.id);
      const endX = this.beatToX(hit.start + hit.length);
      this.app.pushUndo();
      this.activeNote = hit;
      this.origStart = hit.start; this.origLen = hit.length; this.origPitch = hit.pitch;
      this.captureNoteOrigins(clip);
      this.mode = endX - x < 6 ? 'resize' : 'move';
    } else {
      // A blank drag is a marquee; a blank click still draws a note.
      this.mode = 'marquee';
      this.marquee = { x0: x, y0: y, x1: x, y1: y };
      this.marqueeBase = new Set(this.selected);
      this.marqueeToggle = e.shiftKey || e.ctrlKey || e.metaKey;
      this.marqueeMoved = false;
      if (!this.marqueeToggle) this.selected.clear();
    }
    this.draw();
  }

  private applyVelocity(x: number, y: number, clip: MidiClip) {
    const b = this.xToBeat(x);
    const v = Math.max(0.05, Math.min(1, 1 - (y - this.gridH() - 2) / (VEL_H - 8)));
    let best: Note | null = null; let bestD = 0.35;
    for (const n of clip.notes) {
      const d = Math.abs(n.start - b);
      if (d < bestD) { best = n; bestD = d; }
    }
    if (best) { best.velocity = v; this.app.markDirty(); this.draw(); }
  }

  private onMove(e: PointerEvent) {
    const ctx = this.clip(); if (!ctx) return;
    const { clip, track } = ctx;
    const { x, y } = this.pos(e);

    if (this.mode === 'seek') { this.seekTo(x); return; }
    if (this.mode === 'velocity') { this.applyVelocity(x, y, clip); return; }
    if (this.mode === 'erase') {
      const hit = this.noteAt(x, y, clip);
      if (hit) {
        if (!this.eraseUndoTaken) { this.app.pushUndo(); this.eraseUndoTaken = true; }
        clip.notes = clip.notes.filter(n => n !== hit); this.selected.delete(hit.id);
        this.app.markDirty(); this.draw();
      }
      return;
    }
    if (this.mode === 'marquee' && this.marquee) {
      this.marquee.x1 = x;
      this.marquee.y1 = Math.max(RULER_H, Math.min(this.gridH(), y));
      if (Math.abs(x - this.dragStartX) >= 3 || Math.abs(y - this.dragStartY) >= 3) this.marqueeMoved = true;
      if (this.marqueeMoved) this.updateMarqueeSelection(clip);
      this.draw();
      return;
    }
    if (this.mode === 'none' && x < KEY_W && this.previewPitch >= 0) {
      const p2 = this.yToPitch(y);
      if (p2 !== this.previewPitch) {
        this.app.engine.noteOff(track, this.previewPitch);
        this.previewPitch = p2;
        this.app.engine.noteOn(track, p2);
        this.draw();
      }
      return;
    }
    if (!this.activeNote) {
      const hit = y < this.gridH() ? this.noteAt(x, y, clip) : null;
      this.ov.style.cursor = hit ? (this.beatToX(hit.start + hit.length) - x < 6 ? 'ew-resize' : 'move') : 'default';
      return;
    }
    const dBeats = (x - this.dragStartX) / this.pxPerBeat;
    if (this.mode === 'move') {
      const dPitch = this.yToPitch(y) - this.yToPitch(this.dragStartY);
      const origins = [...this.noteOrigins.values()];
      if (!origins.length) return;
      const desiredBeatDelta = this.snap(this.origStart + dBeats) - this.origStart;
      const minStart = Math.min(...origins.map(o => o.start));
      const maxEnd = Math.max(...origins.map(o => o.start + o.length));
      const beatDelta = Math.max(-minStart, Math.min(desiredBeatDelta, clip.length - maxEnd));
      const minPitch = Math.min(...origins.map(o => o.pitch));
      const maxPitch = Math.max(...origins.map(o => o.pitch));
      const pitchDelta = Math.max(PITCH_MIN - minPitch, Math.min(dPitch, PITCH_MAX - maxPitch));
      for (const n of clip.notes) {
        const origin = this.noteOrigins.get(n.id);
        if (!origin) continue;
        n.start = origin.start + beatDelta;
        n.pitch = origin.pitch + pitchDelta;
      }
      if (this.activeNote.pitch !== this.previewPitch && this.previewPitch >= 0) {
        this.app.engine.noteOff(track, this.previewPitch);
        this.previewPitch = this.activeNote.pitch;
        this.app.engine.noteOn(track, this.previewPitch);
      }
      this.app.markDirty();
    } else if (this.mode === 'resize') {
      const origins = [...this.noteOrigins.values()];
      if (!origins.length) return;
      const minLength = this.app.project.snap || 0.125;
      const desiredLength = Math.max(minLength, this.snap(this.origLen + dBeats));
      const desiredDelta = desiredLength - this.origLen;
      const minDelta = Math.max(...origins.map(o => Math.min(minLength, clip.length - o.start) - o.length));
      const maxDelta = Math.min(...origins.map(o => clip.length - o.start - o.length));
      const lengthDelta = Math.max(minDelta, Math.min(desiredDelta, maxDelta));
      for (const n of clip.notes) {
        const origin = this.noteOrigins.get(n.id);
        if (origin) n.length = origin.length + lengthDelta;
      }
      this.app.markDirty();
    }
    this.draw();
  }

  private onUp(_e: PointerEvent) {
    const ctx = this.clip();
    if (ctx && this.mode === 'marquee') {
      if (!this.marqueeMoved && !this.marqueeToggle) this.addNoteAt(this.dragStartX, this.dragStartY, ctx.clip);
      this.marquee = null;
      this.marqueeBase.clear();
      this.marqueeMoved = false;
      this.mode = 'none';
      this.activeNote = null;
      this.app.timeline.draw();
      this.draw();
      return;
    }
    if (ctx && this.previewPitch >= 0) {
      this.app.engine.noteOff(ctx.track, this.previewPitch);
      this.previewPitch = -1;
    }
    if (this.mode !== 'none') { this.app.timeline.draw(); }
    this.mode = 'none';
    this.activeNote = null;
    this.noteOrigins.clear();
    this.eraseUndoTaken = false;
    this.draw();
  }

  private onKey(e: KeyboardEvent) {
    if (this.app.bottomTab !== 'piano') return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
    if (!(e.ctrlKey || e.metaKey)) return;
    const key = e.key.toLowerCase();
    if (key === 'c') {
      e.preventDefault();
      this.copySelected();
    } else if (key === 'v') {
      e.preventDefault();
      this.pasteCopied();
    }
  }

  private onWheel(e: WheelEvent) {
    e.preventDefault();
    if (e.ctrlKey) {
      const { x } = this.pos(e);
      const before = this.xToBeat(x);
      this.pxPerBeat = Math.max(16, Math.min(400, this.pxPerBeat * (e.deltaY > 0 ? 0.85 : 1.18)));
      this.scrollX = Math.max(0, before - (x - KEY_W) / this.pxPerBeat);
    } else if (e.shiftKey) {
      this.scrollX = Math.max(0, this.scrollX + e.deltaY / this.pxPerBeat);
    } else {
      const maxY = (PITCH_MAX - PITCH_MIN + 1) * NOTE_H - this.gridH();
      this.scrollY = Math.max(0, Math.min(Math.max(0, maxY), this.scrollY + e.deltaY * 0.4));
    }
    this.draw();
  }
}
