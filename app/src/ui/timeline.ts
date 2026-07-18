// Arrangement timeline: tracks, clips, waveforms, editing interactions.

import type { App } from './app';
import { Track, Clip, AudioClip, MidiClip, uid, secondsToBeats, beatsToSeconds, clipEndBeat } from '../model';
import { contextMenu, modal, el, btn } from './widgets';

const HEADER_W = 150;
const RULER_H = 26;
const TRACK_H = 64;
const EDGE = 7;

type DragMode = 'none' | 'move' | 'trimL' | 'trimR' | 'fadeIn' | 'fadeOut' | 'loop' | 'scrub';

export class Timeline {
  private app: App;
  private wrap: HTMLElement;
  private cv: HTMLCanvasElement;
  private ov: HTMLCanvasElement;
  pxPerBeat = 32;
  scrollX = 0; // beats
  scrollY = 0; // px
  private drag: DragMode = 'none';
  private dragClip: { track: Track; clip: Clip } | null = null;
  private dragStartX = 0; private dragStartY = 0;
  private dragOrig: { start: number; offset?: number; duration?: number; length?: number; fadeIn?: number; fadeOut?: number; noteStarts?: number[] } | null = null;
  private peakCache = new Map<string, { pairs: Float32Array; buckets: number }>();
  private headerBtns: { x: number; y: number; w: number; h: number; label: string; act: () => void; on: boolean }[] = [];

  constructor(app: App, wrap: HTMLElement) {
    this.app = app;
    this.wrap = wrap;
    this.cv = document.createElement('canvas'); this.cv.className = 'fill';
    this.ov = document.createElement('canvas'); this.ov.className = 'fill';
    wrap.append(this.cv, this.ov);
    new ResizeObserver(() => this.resize()).observe(wrap);
    this.resize();

    this.ov.addEventListener('pointerdown', (e) => this.onDown(e));
    this.ov.addEventListener('pointermove', (e) => this.onMove(e));
    this.ov.addEventListener('pointerup', (e) => this.onUp(e));
    this.ov.addEventListener('dblclick', (e) => this.onDbl(e));
    this.ov.addEventListener('contextmenu', (e) => { e.preventDefault(); this.onCtx(e); });
    this.ov.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.ov.addEventListener('dragover', (e) => { e.preventDefault(); });
    this.ov.addEventListener('drop', (e) => this.onDrop(e));
  }

  private resize() {
    const dpr = devicePixelRatio || 1;
    for (const c of [this.cv, this.ov]) {
      c.width = this.wrap.clientWidth * dpr;
      c.height = this.wrap.clientHeight * dpr;
    }
    this.draw();
  }

  invalidatePeaks(fileId: string | null) {
    if (fileId) this.peakCache.delete(fileId);
    else this.peakCache.clear();
  }

  beatToX(b: number) { return HEADER_W + (b - this.scrollX) * this.pxPerBeat; }
  xToBeat(x: number) { return this.scrollX + (x - HEADER_W) / this.pxPerBeat; }
  private laneY(i: number) { return RULER_H + i * TRACK_H - this.scrollY; }
  private laneIndexAt(y: number): number { return Math.floor((y - RULER_H + this.scrollY) / TRACK_H); }

  private peaks(fileId: string): { pairs: Float32Array; buckets: number } | null {
    const cached = this.peakCache.get(fileId);
    if (cached) return cached;
    const buf = this.app.engine.buffers.get(fileId);
    if (!buf) return null;
    const B = 512;
    const n = Math.ceil(buf.length / B);
    const pairs = new Float32Array(n * 2);
    const d0 = buf.getChannelData(0);
    const d1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : d0;
    for (let i = 0; i < n; i++) {
      let mn = 1, mx = -1;
      const end = Math.min(buf.length, (i + 1) * B);
      for (let j = i * B; j < end; j++) {
        const v = (d0[j] + d1[j]) * 0.5;
        if (v < mn) mn = v; if (v > mx) mx = v;
      }
      pairs[i * 2] = mn; pairs[i * 2 + 1] = mx;
    }
    const rec = { pairs, buckets: B };
    this.peakCache.set(fileId, rec);
    return rec;
  }

  // ---------------------------------------------------------------- drawing

  draw() {
    const dpr = devicePixelRatio || 1;
    const c = this.cv.getContext('2d')!;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = this.wrap.clientWidth, H = this.wrap.clientHeight;
    const p = this.app.project;
    c.fillStyle = '#14161b'; c.fillRect(0, 0, W, H);

    // grid
    const beatsPerBar = p.timeSigNum;
    const firstBeat = Math.floor(this.scrollX);
    const lastBeat = Math.ceil(this.xToBeat(W));
    for (let b = firstBeat; b <= lastBeat; b++) {
      const x = this.beatToX(b);
      if (x < HEADER_W) continue;
      const isBar = b % beatsPerBar === 0;
      c.strokeStyle = isBar ? '#2a2f3a' : '#1c2028';
      c.beginPath(); c.moveTo(x, RULER_H); c.lineTo(x, H); c.stroke();
    }
    // lanes
    p.tracks.forEach((t, i) => {
      const y = this.laneY(i);
      if (y + TRACK_H < RULER_H || y > H) return;
      c.fillStyle = i % 2 ? '#171a20' : '#191c23';
      c.fillRect(HEADER_W, y, W - HEADER_W, TRACK_H);
      c.strokeStyle = '#0a0b0e';
      c.beginPath(); c.moveTo(HEADER_W, y + TRACK_H); c.lineTo(W, y + TRACK_H); c.stroke();
      for (const clip of t.clips) this.drawClip(c, t, clip, y);
    });

    // loop region on ruler
    c.fillStyle = '#101216'; c.fillRect(HEADER_W, 0, W - HEADER_W, RULER_H);
    if (p.loopEnd > p.loopStart) {
      const x0 = this.beatToX(p.loopStart), x1 = this.beatToX(p.loopEnd);
      c.fillStyle = p.loopEnabled ? 'rgba(79,156,240,0.35)' : 'rgba(79,156,240,0.12)';
      c.fillRect(Math.max(HEADER_W, x0), 0, x1 - Math.max(HEADER_W, x0), RULER_H);
    }
    // ruler marks
    c.font = '10px Consolas, monospace';
    for (let b = firstBeat; b <= lastBeat; b++) {
      const x = this.beatToX(b);
      if (x < HEADER_W) continue;
      const isBar = b % beatsPerBar === 0;
      c.strokeStyle = isBar ? '#4a5163' : '#2a2f3a';
      c.beginPath(); c.moveTo(x, isBar ? 10 : 18); c.lineTo(x, RULER_H); c.stroke();
      if (isBar) { c.fillStyle = '#7d8494'; c.fillText(String(b / beatsPerBar + 1), x + 3, 12); }
    }
    c.strokeStyle = '#0a0b0e'; c.beginPath(); c.moveTo(0, RULER_H); c.lineTo(W, RULER_H); c.stroke();

    this.drawHeaders(c, H);
    this.drawPlayhead();
  }

  private drawHeaders(c: CanvasRenderingContext2D, H: number) {
    const p = this.app.project;
    c.fillStyle = '#1e2129'; c.fillRect(0, 0, HEADER_W, H);
    c.fillStyle = '#101216'; c.fillRect(0, 0, HEADER_W, RULER_H);
    c.fillStyle = '#7d8494'; c.font = '10px "Segoe UI"';
    c.fillText('TRACKS', 8, 16);
    this.headerBtns = [];
    p.tracks.forEach((t, i) => {
      const y = this.laneY(i);
      if (y + TRACK_H < RULER_H || y > H) return;
      const sel = t.id === this.app.selectedTrackId;
      c.fillStyle = sel ? '#262b36' : '#1e2129';
      c.fillRect(0, y, HEADER_W, TRACK_H);
      c.fillStyle = t.color; c.fillRect(0, y, 4, TRACK_H);
      c.fillStyle = '#c8cdd8'; c.font = '11px "Segoe UI"';
      c.fillText(t.name, 10, y + 15, HEADER_W - 20);
      c.fillStyle = '#7d8494'; c.font = '9px "Segoe UI"';
      const extra = [t.bridgeSlots.length ? `VST: ${t.bridgeSlots.map(s => s.name).join(' → ')}` : '', t.araSlot ? `ARA: ${t.araSlot.name}` : ''].filter(Boolean).join(' ');
      c.fillText(t.kind === 'midi' ? 'SYNTH ' + extra : 'AUDIO ' + extra, 10, y + 28, HEADER_W - 20);
      // buttons
      const defs: [string, boolean, () => void][] = [
        ['M', t.mute, () => { t.mute = !t.mute; this.app.engine.applyAllMix(); }],
        ['S', t.solo, () => { t.solo = !t.solo; this.app.engine.applyAllMix(); }],
      ];
      if (t.kind === 'audio') {
        defs.push(['R', t.armed, () => {
          const on = !t.armed;
          for (const x of p.tracks) x.armed = false;
          t.armed = on;
        }]);
        defs.push(['I', t.monitor, () => { t.monitor = !t.monitor; }]);
      }
      defs.forEach(([label, on, act], bi) => {
        const bx = 10 + bi * 26, by = y + 38, bw = 22, bh = 16;
        c.fillStyle = on ? (label === 'R' ? '#e05c5c' : label === 'S' ? '#e0a34a' : '#4f9cf0') : '#303542';
        c.fillRect(bx, by, bw, bh);
        c.fillStyle = on ? '#101216' : '#9aa1b0';
        c.font = '10px "Segoe UI"';
        c.fillText(label, bx + 7, by + 12);
        this.headerBtns.push({ x: bx, y: by, w: bw, h: bh, label, act: () => { act(); this.app.markDirty(); this.draw(); }, on });
      });
      c.strokeStyle = '#0a0b0e'; c.beginPath(); c.moveTo(0, y + TRACK_H); c.lineTo(HEADER_W, y + TRACK_H); c.stroke();
    });
    c.strokeStyle = '#0a0b0e'; c.beginPath(); c.moveTo(HEADER_W, 0); c.lineTo(HEADER_W, H); c.stroke();
  }

  private drawClip(c: CanvasRenderingContext2D, t: Track, clip: Clip, laneTop: number) {
    const p = this.app.project;
    const x0 = this.beatToX(clip.start);
    const x1 = this.beatToX(clipEndBeat(clip, p.bpm));
    if (x1 < HEADER_W || x0 > this.wrap.clientWidth) return;
    const y = laneTop + 3, h = TRACK_H - 8;
    const w = Math.max(2, x1 - x0);
    const selected = this.app.selectedClipIds.has(clip.id);
    c.save();
    c.beginPath(); c.rect(Math.max(HEADER_W, x0), laneTop, this.wrap.clientWidth - HEADER_W, TRACK_H); c.clip();

    c.fillStyle = selected ? t.color : t.color + '55';
    c.strokeStyle = selected ? '#fff' : t.color;
    roundRect(c, x0, y, w, h, 3); c.fill(); c.stroke();

    if (clip.kind === 'audio') {
      this.drawWaveform(c, clip, x0, y, w, h, selected ? '#101216' : t.color);
      // fades
      const fInW = secondsToBeats(clip.fadeIn, p.bpm) * this.pxPerBeat;
      const fOutW = secondsToBeats(clip.fadeOut, p.bpm) * this.pxPerBeat;
      c.fillStyle = 'rgba(255,255,255,0.18)';
      if (fInW > 1) { c.beginPath(); c.moveTo(x0, y + h); c.lineTo(x0, y); c.lineTo(x0 + fInW, y); c.closePath(); c.fill(); }
      if (fOutW > 1) { c.beginPath(); c.moveTo(x1, y + h); c.lineTo(x1, y); c.lineTo(x1 - fOutW, y); c.closePath(); c.fill(); }
      c.fillStyle = '#fff';
      c.beginPath(); c.arc(x0 + fInW, y + 5, 3.5, 0, 7); c.fill();
      c.beginPath(); c.arc(x1 - fOutW, y + 5, 3.5, 0, 7); c.fill();
    } else {
      const mc = clip as MidiClip;
      if (mc.notes.length) {
        let lo = 127, hi = 0;
        for (const n of mc.notes) { lo = Math.min(lo, n.pitch); hi = Math.max(hi, n.pitch); }
        const span = Math.max(12, hi - lo + 1);
        c.fillStyle = selected ? '#101216' : '#e8ecf4';
        for (const n of mc.notes) {
          if (n.start < 0 || n.start >= mc.length) continue;
          const nx = x0 + (n.start / 1) * this.pxPerBeat;
          const nw = Math.max(2, n.length * this.pxPerBeat - 1);
          const ny = y + h - 4 - ((n.pitch - lo) / span) * (h - 10);
          c.fillRect(nx, ny, nw, 3);
        }
      }
    }
    c.fillStyle = selected ? '#101216' : '#e8ecf4';
    c.font = '10px "Segoe UI"';
    c.fillText(clip.name, x0 + 5, y + 12, Math.max(10, w - 10));
    c.restore();
  }

  private drawWaveform(c: CanvasRenderingContext2D, clip: AudioClip, x0: number, y: number, w: number, h: number, color: string) {
    const meta = this.app.project.audioFiles.find(f => f.id === clip.fileId);
    const pk = this.peaks(clip.fileId);
    if (!pk || !meta) return;
    const sr = meta.sampleRate;
    const midY = y + h / 2;
    const amp = (h / 2 - 3) * Math.min(2, clip.gain);
    c.strokeStyle = color;
    c.beginPath();
    const cols = Math.floor(w);
    for (let px = 0; px < cols; px++) {
      const tSec = clip.offset + (px / w) * clip.duration;
      const bucket = Math.floor((tSec * sr) / pk.buckets);
      if (bucket < 0 || bucket * 2 + 1 >= pk.pairs.length) continue;
      const mn = pk.pairs[bucket * 2], mx = pk.pairs[bucket * 2 + 1];
      c.moveTo(x0 + px + 0.5, midY - mx * amp);
      c.lineTo(x0 + px + 0.5, midY - mn * amp + 1);
    }
    c.stroke();
  }

  drawPlayhead() {
    const dpr = devicePixelRatio || 1;
    const c = this.ov.getContext('2d')!;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = this.wrap.clientWidth, H = this.wrap.clientHeight;
    c.clearRect(0, 0, W, H);
    const x = this.beatToX(this.app.engine.playheadBeats());
    if (x >= HEADER_W && x <= W) {
      c.strokeStyle = '#e0a34a'; c.lineWidth = 1.5;
      c.beginPath(); c.moveTo(x, 0); c.lineTo(x, H); c.stroke();
      c.fillStyle = '#e0a34a';
      c.beginPath(); c.moveTo(x - 5, 0); c.lineTo(x + 5, 0); c.lineTo(x, 8); c.closePath(); c.fill();
    }
    // auto-follow during playback
    if (this.app.engine.playing) {
      const beat = this.app.engine.playheadBeats();
      const viewEnd = this.xToBeat(W);
      if (beat > viewEnd - 1) { this.scrollX = beat - 2; this.draw(); }
      else if (beat < this.scrollX) { this.scrollX = Math.max(0, beat - 1); this.draw(); }
    }
  }

  // ---------------------------------------------------------------- interaction

  private pos(e: MouseEvent): { x: number; y: number } {
    const r = this.ov.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private clipAt(x: number, y: number): { track: Track; clip: Clip } | null {
    const p = this.app.project;
    const li = this.laneIndexAt(y);
    if (li < 0 || li >= p.tracks.length) return null;
    const t = p.tracks[li];
    const b = this.xToBeat(x);
    for (let i = t.clips.length - 1; i >= 0; i--) {
      const c = t.clips[i];
      if (b >= c.start && b <= clipEndBeat(c, p.bpm)) return { track: t, clip: c };
    }
    return null;
  }

  private onDown(e: PointerEvent) {
    const { x, y } = this.pos(e);
    this.ov.setPointerCapture(e.pointerId);
    this.dragStartX = x; this.dragStartY = y;

    if (x < HEADER_W) {
      for (const b of this.headerBtns) {
        if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) { b.act(); return; }
      }
      const li = this.laneIndexAt(y);
      if (li >= 0 && li < this.app.project.tracks.length) {
        this.app.selectedTrackId = this.app.project.tracks[li].id;
        this.app.refresh();
      }
      return;
    }

    if (y < RULER_H) {
      if (e.shiftKey) {
        this.drag = 'loop';
        const b = this.app.snapBeat(this.xToBeat(x));
        this.app.project.loopStart = b; this.app.project.loopEnd = b;
      } else {
        this.drag = 'scrub';
        this.app.engine.setPlayhead(Math.max(0, this.xToBeat(x)));
      }
      return;
    }

    const hit = this.clipAt(x, y);
    if (hit) {
      const { track, clip } = hit;
      this.app.selectedTrackId = track.id;
      if (!e.ctrlKey && !this.app.selectedClipIds.has(clip.id)) this.app.selectedClipIds.clear();
      this.app.selectedClipIds.add(clip.id);
      this.dragClip = hit;
      const p = this.app.project;
      const x0 = this.beatToX(clip.start);
      const x1 = this.beatToX(clipEndBeat(clip, p.bpm));
      const laneTop = this.laneY(p.tracks.indexOf(track)) + 3;

      if (e.altKey) { this.app.splitClipAt(track, clip, this.xToBeat(x)); this.drag = 'none'; this.dragClip = null; return; }

      if (clip.kind === 'audio' && y < laneTop + 12) {
        const fInX = x0 + secondsToBeats(clip.fadeIn, p.bpm) * this.pxPerBeat;
        const fOutX = x1 - secondsToBeats(clip.fadeOut, p.bpm) * this.pxPerBeat;
        if (Math.abs(x - fInX) < 6) { this.drag = 'fadeIn'; this.beginClipDrag(clip); return; }
        if (Math.abs(x - fOutX) < 6) { this.drag = 'fadeOut'; this.beginClipDrag(clip); return; }
      }
      if (x - x0 < EDGE) this.drag = 'trimL';
      else if (x1 - x < EDGE) this.drag = 'trimR';
      else this.drag = 'move';
      this.beginClipDrag(clip);
      this.app.refresh();
    } else {
      if (!e.ctrlKey) { this.app.selectedClipIds.clear(); }
      const li = this.laneIndexAt(y);
      if (li >= 0 && li < this.app.project.tracks.length) {
        this.app.selectedTrackId = this.app.project.tracks[li].id;
      }
      // clicking empty space moves the playhead (drag to scrub)
      this.drag = 'scrub';
      this.app.engine.setPlayhead(Math.max(0, this.app.snapBeat(this.xToBeat(x))));
      this.app.refresh();
    }
  }

  private beginClipDrag(clip: Clip) {
    this.app.pushUndo();
    this.dragOrig = {
      start: clip.start,
      offset: clip.kind === 'audio' ? clip.offset : undefined,
      duration: clip.kind === 'audio' ? clip.duration : undefined,
      length: clip.kind === 'midi' ? clip.length : undefined,
      fadeIn: clip.kind === 'audio' ? clip.fadeIn : undefined,
      fadeOut: clip.kind === 'audio' ? clip.fadeOut : undefined,
      noteStarts: clip.kind === 'midi' ? clip.notes.map(n => n.start) : undefined,
    };
  }

  private onMove(e: PointerEvent) {
    const { x, y } = this.pos(e);
    const p = this.app.project;

    if (this.drag === 'scrub') { this.app.engine.setPlayhead(Math.max(0, this.xToBeat(x))); return; }
    if (this.drag === 'loop') {
      const b = this.app.snapBeat(this.xToBeat(x));
      p.loopEnd = Math.max(p.loopStart + (p.snap || 0.25), b);
      p.loopEnabled = true;
      this.draw();
      return;
    }
    if (this.drag === 'none' || !this.dragClip || !this.dragOrig) {
      // hover cursor
      const hit = this.clipAt(x, y);
      if (hit) {
        const x0 = this.beatToX(hit.clip.start);
        const x1 = this.beatToX(clipEndBeat(hit.clip, p.bpm));
        this.ov.style.cursor = (x - x0 < EDGE || x1 - x < EDGE) ? 'ew-resize' : 'grab';
      } else this.ov.style.cursor = 'default';
      return;
    }

    const { clip, track } = this.dragClip;
    const dBeats = (x - this.dragStartX) / this.pxPerBeat;
    const o = this.dragOrig;

    if (this.drag === 'move') {
      clip.start = this.app.snapBeat(o.start + dBeats);
      // vertical: move across same-kind tracks
      const li = this.laneIndexAt(y);
      if (li >= 0 && li < p.tracks.length) {
        const target = p.tracks[li];
        if (target !== track && target.kind === track.kind) {
          track.clips = track.clips.filter(c => c !== clip);
          target.clips.push(clip);
          this.dragClip = { track: target, clip };
        }
      }
    } else if (this.drag === 'trimL') {
      if (clip.kind === 'audio') {
        const bpm = p.bpm;
        const newStart = Math.min(this.app.snapBeat(o.start + dBeats), o.start + secondsToBeats(o.duration! - 0.02, bpm));
        const dSec = beatsToSeconds(newStart - o.start, bpm);
        if (o.offset! + dSec >= 0) {
          clip.start = newStart;
          clip.offset = o.offset! + dSec;
          clip.duration = o.duration! - dSec;
        }
      } else {
        const newStart = Math.min(this.app.snapBeat(o.start + dBeats), o.start + o.length! - (p.snap || 0.25));
        const d = newStart - o.start;
        clip.start = newStart;
        const mc = clip as MidiClip;
        mc.length = o.length! - d;
        // shift notes so their absolute timeline positions are preserved
        mc.notes.forEach((n, i) => { n.start = o.noteStarts![i] - d; });
      }
    } else if (this.drag === 'trimR') {
      if (clip.kind === 'audio') {
        const buf = this.app.engine.buffers.get(clip.fileId);
        const maxDur = buf ? buf.duration - clip.offset : Infinity;
        const endB = this.app.snapBeat(o.start + secondsToBeats(o.duration!, p.bpm) + dBeats);
        clip.duration = Math.max(0.02, Math.min(maxDur, beatsToSeconds(endB - clip.start, p.bpm)));
      } else {
        const endB = this.app.snapBeat(o.start + o.length! + dBeats);
        (clip as MidiClip).length = Math.max(p.snap || 0.25, endB - clip.start);
      }
    } else if (this.drag === 'fadeIn' && clip.kind === 'audio') {
      const sec = Math.max(0, Math.min(clip.duration, o.fadeIn! + beatsToSeconds(dBeats, p.bpm)));
      clip.fadeIn = sec;
    } else if (this.drag === 'fadeOut' && clip.kind === 'audio') {
      const sec = Math.max(0, Math.min(clip.duration, o.fadeOut! - beatsToSeconds(dBeats, p.bpm)));
      clip.fadeOut = sec;
    }
    this.draw();
  }

  private onUp(e: PointerEvent) {
    if (this.drag !== 'none' && this.dragClip) {
      this.app.markDirty();
      const t = this.dragClip.track;
      if (t.araSlot) void this.app.syncAraRegions(t);
    }
    this.drag = 'none';
    this.dragClip = null;
    this.dragOrig = null;
  }

  private onDbl(e: MouseEvent) {
    const { x, y } = this.pos(e);
    if (x < HEADER_W) {
      const li = this.laneIndexAt(y);
      if (li >= 0 && li < this.app.project.tracks.length) this.renameTrack(this.app.project.tracks[li]);
      return;
    }
    const hit = this.clipAt(x, y);
    if (hit) {
      if (hit.clip.kind === 'midi') {
        this.app.openMidiClipId = hit.clip.id;
        this.app.setTab('piano');
      }
      return;
    }
    const li = this.laneIndexAt(y);
    if (li < 0 || li >= this.app.project.tracks.length) return;
    const t = this.app.project.tracks[li];
    const beat = this.app.snapBeat(this.xToBeat(x));
    if (t.kind === 'midi') {
      this.app.pushUndo();
      const clip: MidiClip = { id: uid(), kind: 'midi', start: beat, length: this.app.project.timeSigNum, notes: [], name: 'Pattern' };
      t.clips.push(clip);
      this.app.openMidiClipId = clip.id;
      this.app.markDirty();
      this.app.setTab('piano');
    } else {
      this.app.importAudioDialog();
    }
  }

  private onCtx(e: MouseEvent) {
    const { x, y } = this.pos(e);
    if (x < HEADER_W) {
      const li = this.laneIndexAt(y);
      if (li < 0 || li >= this.app.project.tracks.length) return;
      const t = this.app.project.tracks[li];
      contextMenu(e.clientX, e.clientY, [
        ['Rename', () => this.renameTrack(t)],
        ['Delete Track', () => this.app.deleteTrack(t)],
      ]);
      return;
    }
    const hit = this.clipAt(x, y);
    if (!hit) return;
    const { track, clip } = hit;
    this.app.selectedClipIds.clear();
    this.app.selectedClipIds.add(clip.id);
    this.draw();
    const items: (readonly [string, () => void] | 'sep')[] = [
      ['Split at Pointer', () => this.app.splitClipAt(track, clip, this.app.snapBeat(this.xToBeat(x)))],
      ['Duplicate', () => {
        this.app.pushUndo();
        const p = this.app.project;
        const copy = JSON.parse(JSON.stringify(clip)) as Clip;
        copy.id = uid();
        copy.start = clipEndBeat(clip, p.bpm);
        if (copy.kind === 'midi') copy.notes.forEach(n => n.id = uid());
        track.clips.push(copy);
        this.app.markDirty(); this.app.refresh();
      }],
      ['Delete', () => { this.app.selectedClipIds.clear(); this.app.selectedClipIds.add(clip.id); this.app.deleteSelectedClips(); }],
    ];
    if (clip.kind === 'audio') {
      items.push('sep');
      items.push(['Clip Gain…', () => {
        modal('Clip Gain', (body, close) => {
          const inp = el('input') as HTMLInputElement; inp.type = 'number'; inp.step = '0.05'; inp.value = String((clip as AudioClip).gain);
          body.append(inp, btn('OK', () => { this.app.pushUndo(); (clip as AudioClip).gain = Math.max(0, Number(inp.value) || 1); this.app.markDirty(); close(); this.draw(); }));
        });
      }]);
      items.push(['Normalize Fades (0.01s)', () => { this.app.pushUndo(); (clip as AudioClip).fadeIn = 0.01; (clip as AudioClip).fadeOut = 0.01; this.app.markDirty(); this.draw(); }]);
    }
    contextMenu(e.clientX, e.clientY, items);
  }

  private renameTrack(t: Track) {
    modal('Rename Track', (body, close) => {
      const inp = el('input') as HTMLInputElement; inp.type = 'text'; inp.value = t.name;
      body.append(inp, btn('OK', () => { t.name = inp.value || t.name; this.app.markDirty(); close(); this.app.refresh(); }));
    });
  }

  private onWheel(e: WheelEvent) {
    e.preventDefault();
    if (e.ctrlKey) {
      const { x } = this.pos(e);
      const beforeBeat = this.xToBeat(x);
      this.pxPerBeat = Math.max(4, Math.min(256, this.pxPerBeat * (e.deltaY > 0 ? 0.85 : 1.18)));
      this.scrollX = Math.max(0, beforeBeat - (x - HEADER_W) / this.pxPerBeat);
    } else if (e.shiftKey) {
      this.scrollX = Math.max(0, this.scrollX + e.deltaY / this.pxPerBeat);
    } else {
      const totalH = this.app.project.tracks.length * TRACK_H;
      const maxScroll = Math.max(0, totalH - (this.wrap.clientHeight - RULER_H));
      this.scrollY = Math.max(0, Math.min(maxScroll, this.scrollY + e.deltaY * 0.5));
    }
    this.draw();
  }

  private onDrop(e: DragEvent) {
    e.preventDefault();
    const { x, y } = this.pos(e as unknown as MouseEvent);
    const files = e.dataTransfer?.files;
    if (!files?.length) return;
    const li = this.laneIndexAt(y);
    const track = li >= 0 && li < this.app.project.tracks.length ? this.app.project.tracks[li] : null;
    const beat = Math.max(0, this.xToBeat(x));
    for (const f of files) void this.app.importAudioFile(f, track, beat);
  }
}

function roundRect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}
