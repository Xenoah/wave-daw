// Piano roll editor for MIDI clips: draw/move/resize/delete notes, velocity lane.

import type { App } from './app';
import { MidiClip, Note, uid } from '../model';

const KEY_W = 64;
const NOTE_H = 12;
const VEL_H = 60;
const RULER_H = 18;
const PITCH_MAX = 108;
const PITCH_MIN = 21;

type Mode = 'none' | 'add' | 'move' | 'resize' | 'velocity' | 'erase' | 'seek';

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
  private previewPitch = -1;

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
  }

  private clip(): { clip: MidiClip; track: import('../model').Track } | null {
    if (!this.app.openMidiClipId) return null;
    const found = this.app.findClip(this.app.openMidiClipId);
    if (!found || found.clip.kind !== 'midi') return null;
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
      c.fillText('MIDIクリップをダブルクリックして開いてください（シンセトラック上でダブルクリックで新規作成）', 20, 30);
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
      c.fillStyle = pitch === this.previewPitch ? '#4f9cf0' : black ? '#232630' : '#d6dae2';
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
      if (hit) { this.app.pushUndo(); clip.notes = clip.notes.filter(n => n !== hit); this.app.markDirty(); this.draw(); }
      return;
    }
    if (hit) {
      if (!e.ctrlKey && !this.selected.has(hit.id)) this.selected.clear();
      this.selected.add(hit.id);
      const endX = this.beatToX(hit.start + hit.length);
      this.app.pushUndo();
      this.activeNote = hit;
      this.origStart = hit.start; this.origLen = hit.length; this.origPitch = hit.pitch;
      this.mode = endX - x < 6 ? 'resize' : 'move';
    } else {
      this.app.pushUndo();
      const start = Math.max(0, this.snap(this.xToBeat(x)));
      const pitch = this.yToPitch(y);
      const note: Note = { id: uid(), pitch, start, length: this.app.project.snap || 0.25, velocity: 0.8 };
      clip.notes.push(note);
      this.selected.clear(); this.selected.add(note.id);
      this.activeNote = note;
      this.origStart = start; this.origLen = note.length; this.origPitch = pitch;
      this.mode = 'resize'; // drag to set length
      this.app.engine.noteOn(track, pitch);
      this.previewPitch = pitch;
      this.app.markDirty();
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
      if (hit) { clip.notes = clip.notes.filter(n => n !== hit); this.selected.delete(hit.id); this.app.markDirty(); this.draw(); }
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
      const newStart = Math.max(0, this.snap(this.origStart + dBeats));
      const newPitch = Math.max(PITCH_MIN, Math.min(PITCH_MAX, this.origPitch + dPitch));
      const dS = newStart - this.origStart;
      const dP = newPitch - this.origPitch;
      // move all selected relative
      for (const n of clip.notes) {
        if (!this.selected.has(n.id)) continue;
        if (n === this.activeNote) { n.start = newStart; n.pitch = newPitch; }
        else { n.start = Math.max(0, n.start + dS - (this.activeNote.start - this.origStart - dS) * 0); n.pitch = Math.max(PITCH_MIN, Math.min(PITCH_MAX, n.pitch + dP)); }
      }
      // note: for multi-select we apply delta once per frame; store origin per note would be more precise
      this.origStart = newStart; this.origPitch = newPitch;
      this.dragStartX = x; this.dragStartY = y;
      if (this.activeNote.pitch !== this.previewPitch && this.previewPitch >= 0) {
        this.app.engine.noteOff(track, this.previewPitch);
        this.previewPitch = this.activeNote.pitch;
        this.app.engine.noteOn(track, this.previewPitch);
      }
      this.app.markDirty();
    } else if (this.mode === 'resize') {
      const end = this.snap(this.xToBeat(x)) + (this.app.project.snap || 0.25);
      this.activeNote.length = Math.max(this.app.project.snap || 0.125, end - this.activeNote.start);
      this.app.markDirty();
    }
    this.draw();
  }

  private onUp(_e: PointerEvent) {
    const ctx = this.clip();
    if (ctx && this.previewPitch >= 0) {
      this.app.engine.noteOff(ctx.track, this.previewPitch);
      this.previewPitch = -1;
    }
    if (this.mode !== 'none') { this.app.timeline.draw(); }
    this.mode = 'none';
    this.activeNote = null;
    this.draw();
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
