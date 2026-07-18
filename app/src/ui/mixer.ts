// Mixer panel: channel strips, meters, FX editors, synth editor, bridge plugin slots.

import type { App } from './app';
import { Track, FxChain, SynthParams } from '../model';
import { el, btn, knob, modal, toast, fmtDb, fmtHz, fmtMs } from './widgets';
import { t as tr } from '../i18n';

export class Mixer {
  private app: App;
  private wrap: HTMLElement;
  private meterCtxs: { analyser: AnalyserNode; canvas: HTMLCanvasElement; buf: Float32Array<ArrayBuffer> }[] = [];

  constructor(app: App, wrap: HTMLElement) {
    this.app = app;
    this.wrap = wrap;
    this.rebuild();
  }

  rebuild() {
    this.wrap.innerHTML = '';
    this.meterCtxs = [];
    const mixer = el('div', 'mixer');
    for (const t of this.app.project.tracks) mixer.append(this.strip(t));
    mixer.append(this.masterStrip());
    this.wrap.append(mixer);
  }

  updateMeters() {
    for (const m of this.meterCtxs) {
      const peak = this.app.engine.meterPeak(m.analyser, m.buf);
      const c = m.canvas.getContext('2d')!;
      const H = m.canvas.height;
      c.clearRect(0, 0, m.canvas.width, H);
      const db = peak <= 0.0001 ? -60 : Math.max(-60, 20 * Math.log10(peak));
      const h = ((db + 60) / 60) * H;
      const grad = c.createLinearGradient(0, H, 0, 0);
      grad.addColorStop(0, '#5fbf7a'); grad.addColorStop(0.75, '#e0a34a'); grad.addColorStop(0.95, '#e05c5c');
      c.fillStyle = grad;
      c.fillRect(0, H - h, m.canvas.width, h);
    }
  }

  private strip(t: Track): HTMLElement {
    const s = el('div', 'strip');
    const name = el('div', 'strip-name', t.name);
    name.style.color = t.color;
    s.append(name);

    // bridge / instrument row
    if (t.kind === 'midi') {
      const synthBtn = btn(t.bridgeSlots.length ? `VST ×${t.bridgeSlots.length}▸` : 'Synth', () => {
        if (t.bridgeSlots.length) this.bridgeChainMenu(t);
        else this.synthEditor(t);
      }, t.bridgeSlots.length ? 'fx-on' : '');
      s.append(synthBtn);
      if (this.app.bridge.connected) {
        s.append(btn(t.bridgeSlots.length ? '+FX' : '+VST', () => this.pluginPicker(t, t.bridgeSlots.length ? 'fx' : 'instrument'), ''));
      }
    } else {
      const row = el('div', 'btns');
      if (t.bridgeSlots.length) row.append(btn(`VST×${t.bridgeSlots.length}▸`, () => this.bridgeChainMenu(t), 'fx-on'));
      if (this.app.bridge.connected) row.append(btn('+VST', () => this.pluginPicker(t, 'fx')));
      if (t.araSlot) row.append(btn('ARA▸', () => this.araMenu(t), 'fx-on'));
      else if (this.app.bridge.connected) row.append(btn('+ARA', () => this.araPicker(t)));
      if (row.childNodes.length) s.append(row);
    }

    // FX buttons
    const fxRow = el('div', 'fx-btns');
    fxRow.append(
      btn('EQ', () => this.fxEditor(t.name + ' EQ', t.fx, 'eq', t), t.fx.eq.enabled ? 'fx-on' : ''),
      btn('CMP', () => this.fxEditor(t.name + ' Comp', t.fx, 'comp', t), t.fx.comp.enabled ? 'fx-on' : ''),
      btn('DLY', () => this.fxEditor(t.name + ' Delay', t.fx, 'delay', t), t.fx.delay.enabled ? 'fx-on' : ''),
      btn('REV', () => this.fxEditor(t.name + ' Reverb', t.fx, 'reverb', t), t.fx.reverb.enabled ? 'fx-on' : ''),
    );
    s.append(fxRow);

    // pan
    s.append(knob({
      label: 'Pan', min: -1, max: 1, value: t.pan,
      fmt: v => Math.abs(v) < 0.01 ? 'C' : (v < 0 ? 'L' : 'R') + Math.round(Math.abs(v) * 100),
      onChange: v => { t.pan = v; this.app.engine.applyTrackMix(t); this.app.markDirty(); },
    }));

    // fader + meter
    const row = el('div', 'fader-row');
    const fader = el('input') as HTMLInputElement;
    fader.type = 'range'; fader.className = 'fader';
    fader.min = '0'; fader.max = '1.5'; fader.step = '0.01'; fader.value = String(t.gain);
    fader.addEventListener('input', () => {
      t.gain = Number(fader.value);
      this.app.engine.applyTrackMix(t);
      gainLabel.textContent = fmtDb(t.gain);
      this.app.markDirty();
    });
    const meter = document.createElement('canvas');
    meter.className = 'meter-canvas'; meter.width = 10; meter.height = 120;
    const nodes = this.app.engine.tracks.get(t.id);
    if (nodes) this.meterCtxs.push({ analyser: nodes.analyser, canvas: meter, buf: new Float32Array(nodes.analyser.fftSize) });
    row.append(fader, meter);
    s.append(row);
    const gainLabel = el('div', 'klabel', fmtDb(t.gain));
    s.append(gainLabel);

    // mute/solo
    const btns = el('div', 'btns');
    const m = btn('M', () => { t.mute = !t.mute; this.app.engine.applyAllMix(); m.classList.toggle('active', t.mute); this.app.timeline.draw(); this.app.markDirty(); }, t.mute ? 'active' : '');
    const so = btn('S', () => { t.solo = !t.solo; this.app.engine.applyAllMix(); so.classList.toggle('active', t.solo); this.app.timeline.draw(); this.app.markDirty(); }, t.solo ? 'active' : '');
    btns.append(m, so);
    s.append(btns);
    return s;
  }

  private masterStrip(): HTMLElement {
    const app = this.app;
    const s = el('div', 'strip master');
    s.append(el('div', 'strip-name', 'MASTER'));
    const fxRow = el('div', 'fx-btns');
    const p = app.project;
    fxRow.append(
      btn('EQ', () => this.fxEditor('Master EQ', p.masterFx, 'eq', null), p.masterFx.eq.enabled ? 'fx-on' : ''),
      btn('CMP', () => this.fxEditor('Master Comp', p.masterFx, 'comp', null), p.masterFx.comp.enabled ? 'fx-on' : ''),
      btn('DLY', () => this.fxEditor('Master Delay', p.masterFx, 'delay', null), p.masterFx.delay.enabled ? 'fx-on' : ''),
      btn('REV', () => this.fxEditor('Master Reverb', p.masterFx, 'reverb', null), p.masterFx.reverb.enabled ? 'fx-on' : ''),
    );
    s.append(fxRow);
    const row = el('div', 'fader-row');
    const fader = el('input') as HTMLInputElement;
    fader.type = 'range'; fader.className = 'fader'; fader.min = '0'; fader.max = '1.5'; fader.step = '0.01';
    fader.value = String(p.masterGain);
    const gl = el('div', 'klabel', fmtDb(p.masterGain));
    fader.addEventListener('input', () => {
      p.masterGain = Number(fader.value);
      app.engine.applyAllMix();
      gl.textContent = fmtDb(p.masterGain);
      app.markDirty();
    });
    const meter = document.createElement('canvas');
    meter.className = 'meter-canvas'; meter.width = 10; meter.height = 120;
    this.meterCtxs.push({ analyser: app.engine.masterAnalyser, canvas: meter, buf: new Float32Array(app.engine.masterAnalyser.fftSize) });
    row.append(fader, meter);
    s.append(row, gl);
    return s;
  }

  // ---------------------------------------------------------------- editors

  private applyFx(t: Track | null) {
    if (t) { this.app.engine.applyTrackMix(t); }
    else this.app.engine.applyAllMix();
    this.app.markDirty();
  }

  private fxEditor(title: string, fx: FxChain, which: 'eq' | 'comp' | 'delay' | 'reverb', t: Track | null) {
    modal(title, (body) => {
      const sec = el('div', 'fx-section');
      const head = el('div', 'fx-head');
      const on = fx[which];
      const enBtn = btn(on.enabled ? 'ON' : 'OFF', () => {
        on.enabled = !on.enabled;
        enBtn.textContent = on.enabled ? 'ON' : 'OFF';
        enBtn.classList.toggle('fx-on', on.enabled);
        this.applyFx(t); this.rebuild();
      }, on.enabled ? 'fx-on' : '');
      head.append(enBtn, el('span', '', title));
      const ctr = el('div', 'fx-controls');
      sec.append(head, ctr);
      body.append(sec);
      const A = () => this.applyFx(t);

      if (which === 'eq') {
        const e = fx.eq;
        ctr.append(
          knob({ label: 'Low dB', min: -18, max: 18, value: e.lowGain, fmt: v => v.toFixed(1), onChange: v => { e.lowGain = v; A(); } }),
          knob({ label: 'Mid dB', min: -18, max: 18, value: e.midGain, fmt: v => v.toFixed(1), onChange: v => { e.midGain = v; A(); } }),
          knob({ label: 'Mid Hz', min: 200, max: 8000, value: e.midFreq, log: true, fmt: fmtHz, onChange: v => { e.midFreq = v; A(); } }),
          knob({ label: 'High dB', min: -18, max: 18, value: e.highGain, fmt: v => v.toFixed(1), onChange: v => { e.highGain = v; A(); } }),
        );
      } else if (which === 'comp') {
        const c = fx.comp;
        ctr.append(
          knob({ label: 'Thresh', min: -60, max: 0, value: c.threshold, fmt: v => v.toFixed(0) + 'dB', onChange: v => { c.threshold = v; A(); } }),
          knob({ label: 'Ratio', min: 1, max: 20, value: c.ratio, fmt: v => v.toFixed(1) + ':1', onChange: v => { c.ratio = v; A(); } }),
          knob({ label: 'Attack', min: 0.001, max: 0.3, value: c.attack, log: true, fmt: fmtMs, onChange: v => { c.attack = v; A(); } }),
          knob({ label: 'Release', min: 0.02, max: 1.5, value: c.release, log: true, fmt: fmtMs, onChange: v => { c.release = v; A(); } }),
          knob({ label: 'Makeup', min: 0, max: 24, value: c.makeup, fmt: v => v.toFixed(1) + 'dB', onChange: v => { c.makeup = v; A(); } }),
        );
      } else if (which === 'delay') {
        const d = fx.delay;
        const syncBtn = btn(d.sync ? 'SYNC' : 'FREE', () => { d.sync = !d.sync; syncBtn.textContent = d.sync ? 'SYNC' : 'FREE'; A(); });
        ctr.append(syncBtn);
        ctr.append(
          knob({ label: 'Div (beats)', min: 0.125, max: 2, value: d.division, fmt: v => v.toFixed(3), onChange: v => { d.division = v; A(); } }),
          knob({ label: 'Time', min: 0.02, max: 2, value: d.time, log: true, fmt: fmtMs, onChange: v => { d.time = v; A(); } }),
          knob({ label: 'Feedback', min: 0, max: 0.95, value: d.feedback, fmt: v => Math.round(v * 100) + '%', onChange: v => { d.feedback = v; A(); } }),
          knob({ label: 'Mix', min: 0, max: 1, value: d.mix, fmt: v => Math.round(v * 100) + '%', onChange: v => { d.mix = v; A(); } }),
        );
      } else {
        const r = fx.reverb;
        ctr.append(
          knob({ label: 'Size', min: 0, max: 1, value: r.size, fmt: v => Math.round(v * 100) + '%', onChange: v => { r.size = v; this.applyFx(t); this.app.engine.refreshReverb(t); } }),
          knob({ label: 'Damp', min: 0, max: 1, value: r.damp, fmt: v => Math.round(v * 100) + '%', onChange: v => { r.damp = v; this.app.engine.refreshReverb(t); } }),
          knob({ label: 'Mix', min: 0, max: 1, value: r.mix, fmt: v => Math.round(v * 100) + '%', onChange: v => { r.mix = v; A(); } }),
        );
      }
    });
  }

  private synthEditor(t: Track) {
    modal(t.name + ' — Synth', (body) => {
      const s: SynthParams = t.synth;
      const mk = (label: string, min: number, max: number, val: number, set: (v: number) => void, log = false, fmt?: (v: number) => string) =>
        knob({ label, min, max, value: val, log, fmt, onChange: v => { set(v); this.app.markDirty(); } });

      const waves: OscillatorType[] = ['sine', 'triangle', 'sawtooth', 'square'];
      const oscSec = el('div', 'fx-section');
      oscSec.append(el('div', 'fx-head', 'OSCILLATORS'));
      const oscCtr = el('div', 'fx-controls');
      const w1 = el('select') as HTMLSelectElement;
      const w2 = el('select') as HTMLSelectElement;
      for (const w of waves) {
        w1.append(new Option(w, w)); w2.append(new Option(w, w));
      }
      w1.value = s.wave1; w2.value = s.wave2;
      w1.onchange = () => { s.wave1 = w1.value as OscillatorType; this.app.markDirty(); };
      w2.onchange = () => { s.wave2 = w2.value as OscillatorType; this.app.markDirty(); };
      oscCtr.append(w1, w2,
        mk('Osc2 Det', -50, 50, s.osc2Detune, v => s.osc2Detune = v, false, v => v.toFixed(0) + 'ct'),
        mk('Osc2 Mix', 0, 1, s.osc2Mix, v => s.osc2Mix = v),
        mk('Sub', 0, 1, s.sub, v => s.sub = v),
        mk('Gain', 0, 1, s.gain, v => s.gain = v),
      );
      oscSec.append(oscCtr);

      const fltSec = el('div', 'fx-section');
      fltSec.append(el('div', 'fx-head', 'FILTER'));
      const fltCtr = el('div', 'fx-controls');
      fltCtr.append(
        mk('Cutoff', 40, 16000, s.cutoff, v => s.cutoff = v, true, fmtHz),
        mk('Reso', 0.1, 20, s.resonance, v => s.resonance = v, true),
        mk('Env Amt', 0, 1, s.filterEnv, v => s.filterEnv = v),
      );
      fltSec.append(fltCtr);

      const envSec = el('div', 'fx-section');
      envSec.append(el('div', 'fx-head', 'ENVELOPE'));
      const envCtr = el('div', 'fx-controls');
      envCtr.append(
        mk('Attack', 0.001, 2, s.attack, v => s.attack = v, true, fmtMs),
        mk('Decay', 0.01, 2, s.decay, v => s.decay = v, true, fmtMs),
        mk('Sustain', 0, 1, s.sustain, v => s.sustain = v),
        mk('Release', 0.01, 4, s.release, v => s.release = v, true, fmtMs),
      );
      envSec.append(envCtr);

      body.append(oscSec, fltSec, envSec);
      const preview = btn('Preview (C4)', () => {
        this.app.engine.noteOn(t, 60);
        setTimeout(() => this.app.engine.noteOff(t, 60), 400);
      });
      body.append(preview);
    });
  }

  // ---------------------------------------------------------------- bridge slots

  private pluginPicker(t: Track, kind: 'instrument' | 'fx') {
    modal(tr('mixer.selectVst'), async (body, close) => {
      try {
        const plugins = await this.app.bridge.listPlugins();
        const list = plugins.filter(p => kind === 'instrument' ? p.isInstrument : true);
        if (!list.length) { body.append(el('div', '', tr('mixer.noPlugins'))); return; }
        for (const p of list) {
          const row = el('div', 'list-item');
          row.append(el('span', '', `${p.name} ${p.isInstrument ? '[Inst]' : '[FX]'}${p.hasAra ? ' [ARA]' : ''}`), el('span', 'dim', p.vendor));
          row.addEventListener('click', () => { close(); void this.app.attachBridgePlugin(t, p, kind); });
          body.append(row);
        }
      } catch (err) { body.append(el('div', '', String(err))); }
    });
  }

  private bridgeChainMenu(t: Track) {
    modal(tr('mixer.chainTitle', { track: t.name }), (body, close) => {
      const node = this.app.bridgeNodes.get(t.id);
      t.bridgeSlots.forEach((slot, index) => {
        const row = el('div', 'plugin-chain-row');
        const title = el('div', 'plugin-chain-title', `${index + 1}. ${slot.name} ${slot.kind === 'instrument' ? '[Inst]' : '[FX]'}`);
        const actions = el('div', 'plugin-chain-actions');
        actions.append(
          btn('UI', async () => {
            if (!node) { toast(tr('mixer.instanceMissing'), true); return; }
            try { await this.app.bridge.openEditor(node.instance, index); } catch (e) { toast(String(e), true); }
          }),
          btn(slot.bypass ? tr('mixer.enable') : tr('mixer.bypass'), () => void this.app.setBridgePluginBypass(t, slot.id, !slot.bypass)),
          btn('↑', () => void this.app.moveBridgePlugin(t, slot.id, -1)),
          btn('↓', () => void this.app.moveBridgePlugin(t, slot.id, 1)),
          btn('×', () => { close(); void this.app.detachBridgePlugin(t, slot.id); }),
        );
        row.append(title, actions); body.append(row);
      });
      body.append(btn(tr('mixer.addEffect'), () => { close(); this.pluginPicker(t, 'fx'); }));
      body.append(btn(tr('mixer.saveAllStates'), async () => {
        if (!node) return;
        try {
          const { states } = await this.app.bridge.getChainState(node.instance);
          states.forEach((state, index) => { if (state && t.bridgeSlots[index]) t.bridgeSlots[index].state = state; });
          this.app.markDirty(); toast(tr('mixer.chainStateSaved'));
        } catch (e) { toast(String(e), true); }
      }));
    });
  }

  private araPicker(t: Track) {
    modal(tr('ara.select'), async (body, close) => {
      try {
        const plugins = (await this.app.bridge.listPlugins()).filter(p => p.hasAra);
        if (!plugins.length) { body.append(el('div', '', tr('ara.notFound'))); return; }
        for (const p of plugins) {
          const row = el('div', 'list-item');
          row.append(el('span', '', p.name), el('span', 'dim', p.vendor));
          row.addEventListener('click', () => { close(); void this.app.setupAraForTrack(t, p.id); });
          body.append(row);
        }
      } catch (err) { body.append(el('div', '', String(err))); }
    });
  }

  private araMenu(t: Track) {
    const slot = t.araSlot!;
    modal(`ARA: ${slot.name} (${t.name})`, (body, close) => {
      const inst = this.app.araInstances.get(t.id);
      body.append(btn(tr('ara.openEditor'), async () => {
        if (inst === undefined) { toast(tr('ara.instanceMissing'), true); return; }
        try { await this.app.bridge.openEditor(inst); } catch (e) { toast(String(e), true); }
      }));
      body.append(btn(tr('ara.saveArchive'), async () => {
        if (inst === undefined) return;
        try {
          slot.archive = (await this.app.bridge.araArchive(inst)).archive;
          this.app.markDirty();
          toast(tr('ara.archiveSaved', { size: Math.round((slot.archive.length * 3 / 4) / 1024) }));
        } catch (e) { toast(String(e), true); }
      }));
      body.append(btn(tr('ara.resync'), async () => {
        try { await this.app.syncAraRegions(t); toast(tr('ara.synced')); } catch (e) { toast(String(e), true); }
      }));
      body.append(btn(tr('ara.showNotes'), async () => {
        if (inst === undefined) return;
        try {
          const clip = t.clips.find(c => c.kind === 'audio');
          if (!clip || clip.kind !== 'audio') { toast(tr('ara.noAudioClip'), true); return; }
          const r = await this.app.bridge.araNotes(inst, clip.fileId);
          toast(tr('ara.noteCount', { count: r.notes.length }));
        } catch (e) { toast(String(e), true); }
      }));
      body.append(btn(tr('ara.detach'), () => { close(); void this.app.detachAra(t); }));
    });
  }
}
