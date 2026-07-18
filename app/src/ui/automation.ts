// Automation editor: per-track parameter lanes with draggable points.

import type { App } from './app';
import { AUTO_PARAMS, AutoParam, AutomationLane, autoParamRange, uid, vstAutoParam } from '../model';
import { el, btn } from './widgets';
import { localizeElement, t as tr } from '../i18n';

const PAD_L = 64;

export class AutomationEditor {
  private app: App;
  private wrap: HTMLElement;
  private bar: HTMLElement;
  private cvWrap: HTMLElement;
  private cv: HTMLCanvasElement;
  private paramSel: HTMLSelectElement;
  pxPerBeat = 32;
  scrollX = 0;
  private dragIdx = -1;

  constructor(app: App, wrap: HTMLElement) {
    this.app = app;
    this.wrap = wrap;
    const outer = el('div', 'autom-wrap');
    this.bar = el('div', 'autom-bar');
    this.paramSel = el('select') as HTMLSelectElement;
    this.paramSel.addEventListener('change', () => this.draw());
    this.bar.append(localizeElement(el('span', '', tr('automation.parameter')), 'automation.parameter'), this.paramSel);
    this.bar.append(localizeElement(btn(tr('automation.toggleLane'), () => {
      const lane = this.lane(false);
      if (lane) { lane.enabled = !lane.enabled; this.app.markDirty(); this.draw(); }
    }), 'automation.toggleLane'));
    this.bar.append(localizeElement(btn(tr('automation.clear'), () => {
      const lane = this.lane(false);
      if (lane) { this.app.pushUndo(); lane.points = []; this.app.markDirty(); this.draw(); }
    }), 'automation.clear'));
    this.cvWrap = el('div', 'autom-canvas-wrap');
    this.cv = document.createElement('canvas'); this.cv.className = 'fill';
    this.cvWrap.append(this.cv);
    outer.append(this.bar, this.cvWrap);
    wrap.append(outer);
    new ResizeObserver(() => this.draw()).observe(this.cvWrap);

    this.cv.addEventListener('pointerdown', (e) => this.onDown(e));
    this.cv.addEventListener('pointermove', (e) => this.onMove(e));
    this.cv.addEventListener('pointerup', () => { this.dragIdx = -1; });
    this.cv.addEventListener('contextmenu', (e) => { e.preventDefault(); this.onErase(e); });
    this.cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (e.ctrlKey) this.pxPerBeat = Math.max(4, Math.min(256, this.pxPerBeat * (e.deltaY > 0 ? 0.85 : 1.18)));
      else this.scrollX = Math.max(0, this.scrollX + e.deltaY / this.pxPerBeat);
      this.draw();
    }, { passive: false });
  }

  private track() { return this.app.selectedTrack(); }

  private rebuildParamList() {
    const t = this.track();
    const cur = this.paramSel.value;
    this.paramSel.innerHTML = '';
    for (const p of AUTO_PARAMS) {
      if (p.midiOnly && t?.kind !== 'midi') continue;
      const has = t?.automation.some(l => l.param === p.id && l.points.length);
      this.paramSel.append(new Option(p.label + (has ? ' ●' : ''), p.id));
    }
    for (const slot of t?.bridgeSlots ?? []) {
      for (const p of (slot.parameters ?? []).filter(p => (p.flags & 1) !== 0 && (p.flags & 2) === 0)) {
        const id = vstAutoParam(slot.id, p.id);
        const has = t?.automation.some(l => l.param === id && l.points.length);
        this.paramSel.append(new Option(`${slot.name} · ${p.title}${p.units ? ` (${p.units})` : ''}${has ? ' ●' : ''}`, id));
      }
    }
    if ([...this.paramSel.options].some(o => o.value === cur)) this.paramSel.value = cur;
  }

  private lane(create: boolean): AutomationLane | null {
    const t = this.track(); if (!t) return null;
    const param = this.paramSel.value as AutoParam;
    let lane = t.automation.find(l => l.param === param) ?? null;
    if (!lane && create) {
      lane = { id: uid(), param, points: [], enabled: true };
      t.automation.push(lane);
    }
    return lane;
  }

  private beatToX(b: number) { return PAD_L + (b - this.scrollX) * this.pxPerBeat; }
  private xToBeat(x: number) { return this.scrollX + (x - PAD_L) / this.pxPerBeat; }

  draw() {
    this.rebuildParamList();
    const dpr = devicePixelRatio || 1;
    this.cv.width = this.cvWrap.clientWidth * dpr;
    this.cv.height = this.cvWrap.clientHeight * dpr;
    const c = this.cv.getContext('2d')!;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = this.cvWrap.clientWidth, H = this.cvWrap.clientHeight;
    c.fillStyle = '#14161b'; c.fillRect(0, 0, W, H);
    const t = this.track();
    if (!t) { c.fillStyle = '#7d8494'; c.fillText(tr('automation.selectTrack'), 20, 30); return; }
    const param = this.paramSel.value as AutoParam;
    const range = autoParamRange(param, t);
    const lane = t.automation.find(l => l.param === param);

    // grid
    const p = this.app.project;
    for (let b = Math.floor(this.scrollX); b <= this.xToBeat(W); b++) {
      const x = this.beatToX(b);
      c.strokeStyle = b % p.timeSigNum === 0 ? '#2a2f3a' : '#1c2028';
      c.beginPath(); c.moveTo(x, 0); c.lineTo(x, H); c.stroke();
    }
    // value scale
    c.fillStyle = '#7d8494'; c.font = '9px Consolas';
    for (let i = 0; i <= 4; i++) {
      const v = range.max - (i / 4) * (range.max - range.min);
      const y = (i / 4) * (H - 16) + 8;
      c.fillText(v >= 1000 ? (v / 1000).toFixed(1) + 'k' : v.toFixed(v < 10 ? 2 : 0), 4, y + 3);
      c.strokeStyle = '#1c2028';
      c.beginPath(); c.moveTo(PAD_L, y); c.lineTo(W, y); c.stroke();
    }

    const valToY = (v: number) => 8 + (1 - (v - range.min) / (range.max - range.min)) * (H - 16);

    if (lane && lane.points.length) {
      c.strokeStyle = lane.enabled ? t.color : '#555';
      c.lineWidth = 2;
      c.beginPath();
      lane.points.forEach((pt, i) => {
        const x = this.beatToX(pt.beat), y = valToY(pt.value);
        if (i === 0) { c.moveTo(PAD_L, y); c.lineTo(x, y); }
        c.lineTo(x, y);
      });
      const last = lane.points[lane.points.length - 1];
      c.lineTo(W, valToY(last.value));
      c.stroke();
      c.lineWidth = 1;
      for (const pt of lane.points) {
        c.fillStyle = '#fff';
        c.beginPath(); c.arc(this.beatToX(pt.beat), valToY(pt.value), 4, 0, 7); c.fill();
      }
    } else {
      c.fillStyle = '#5d6474'; c.font = '11px "Segoe UI"';
      c.fillText(tr('automation.hint', { track: t.name, parameter: range.label }), PAD_L + 12, 22);
    }
    // playhead
    const x = this.beatToX(this.app.engine.playheadBeats());
    if (x > PAD_L) { c.strokeStyle = '#e0a34a'; c.beginPath(); c.moveTo(x, 0); c.lineTo(x, H); c.stroke(); }
  }

  private valFromY(y: number): number {
    const range = autoParamRange(this.paramSel.value as AutoParam, this.track() ?? undefined);
    const H = this.cvWrap.clientHeight;
    const n = 1 - (y - 8) / (H - 16);
    return Math.max(range.min, Math.min(range.max, range.min + n * (range.max - range.min)));
  }

  private onDown(e: PointerEvent) {
    const r = this.cv.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    if (x < PAD_L || e.button === 2) return;
    const lane = this.lane(true); if (!lane) return;
    this.cv.setPointerCapture(e.pointerId);
    // near existing point?
    const range = autoParamRange(lane.param, this.track() ?? undefined);
    const H = this.cvWrap.clientHeight;
    const valToY = (v: number) => 8 + (1 - (v - range.min) / (range.max - range.min)) * (H - 16);
    let idx = lane.points.findIndex(pt => Math.abs(this.beatToX(pt.beat) - x) < 7 && Math.abs(valToY(pt.value) - y) < 7);
    this.app.pushUndo();
    if (idx < 0) {
      const pt = { beat: this.app.snapBeat(this.xToBeat(x)), value: this.valFromY(y) };
      lane.points.push(pt);
      lane.points.sort((a, b) => a.beat - b.beat);
      idx = lane.points.indexOf(pt);
    }
    this.dragIdx = idx;
    this.app.markDirty();
    this.draw();
  }

  private onMove(e: PointerEvent) {
    if (this.dragIdx < 0) return;
    const lane = this.lane(false); if (!lane) return;
    const r = this.cv.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const pt = lane.points[this.dragIdx];
    if (!pt) return;
    pt.beat = Math.max(0, this.app.snapBeat(this.xToBeat(x)));
    pt.value = this.valFromY(y);
    lane.points.sort((a, b) => a.beat - b.beat);
    this.dragIdx = lane.points.indexOf(pt);
    this.app.markDirty();
    this.draw();
  }

  private onErase(e: MouseEvent) {
    const lane = this.lane(false); if (!lane) return;
    const r = this.cv.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const range = autoParamRange(lane.param, this.track() ?? undefined);
    const H = this.cvWrap.clientHeight;
    const valToY = (v: number) => 8 + (1 - (v - range.min) / (range.max - range.min)) * (H - 16);
    const idx = lane.points.findIndex(pt => Math.abs(this.beatToX(pt.beat) - x) < 7 && Math.abs(valToY(pt.value) - y) < 7);
    if (idx >= 0) {
      this.app.pushUndo();
      lane.points.splice(idx, 1);
      this.app.markDirty();
      this.draw();
    }
  }
}
