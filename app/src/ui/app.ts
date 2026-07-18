// Application shell: state, toolbar, panels, project management, bridge glue.

import {
  Project, Track, Clip, MidiClip, AudioClip, defaultProject, defaultTrack, uid,
  serializeProject, deserializeProject, secondsToBeats, beatsToSeconds, AudioFileMeta,
} from '../model';
import { Engine } from '../audio/engine';
import { renderProject, renderStems } from '../audio/render';
import { encodeWav, decodeWav } from '../wav';
import * as db from '../db';
import { BridgeClient, BridgeTrackNode, bridgeBake, BridgePluginInfo } from '../bridge/client';
import { el, btn, modal, toast, download, pickFile, contextMenu } from './widgets';
import { Timeline } from './timeline';
import { PianoRoll } from './pianoroll';
import { Mixer } from './mixer';
import { AutomationEditor } from './automation';

export class App {
  project: Project;
  engine: Engine;
  bridge = new BridgeClient();
  bridgeNodes = new Map<string, BridgeTrackNode>();
  araInstances = new Map<string, number>(); // trackId -> ARA instance
  araSyncedTracks = new Set<string>();

  selectedTrackId: string | null = null;
  selectedClipIds = new Set<string>();
  openMidiClipId: string | null = null;
  bottomTab: 'piano' | 'mixer' | 'automation' = 'mixer';

  timeline!: Timeline;
  pianoRoll!: PianoRoll;
  mixer!: Mixer;
  automation!: AutomationEditor;

  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private root: HTMLElement;
  private timeDisplay!: HTMLElement;
  private playBtn!: HTMLButtonElement;
  private recBtn!: HTMLButtonElement;
  private bridgeDot!: HTMLElement;
  private bridgeLabel!: HTMLElement;
  private panelBodies!: Record<string, HTMLElement>;
  private tabBtns!: Record<string, HTMLButtonElement>;
  private statusMsg!: HTMLElement;
  dirty = false;

  constructor(root: HTMLElement) {
    this.root = root;
    this.project = defaultProject();
    this.selectedTrackId = this.project.tracks[0].id;
    this.engine = this.makeEngine();
    this.buildUi();
    this.bridge.onStatus = () => this.updateBridgeUi();
    this.bridge.connect();
    setInterval(() => { if (this.bridge.status === 'disconnected') this.bridge.connect(); }, 5000);
    setInterval(() => { if (this.dirty) void this.saveProject(true); }, 20000);
    requestAnimationFrame(() => this.animate());
    addEventListener('keydown', (e) => this.onKey(e));
    addEventListener('beforeunload', (e) => { if (this.dirty) { e.preventDefault(); } });
  }

  private makeEngine(): Engine {
    return new Engine(this.project, {
      createBridgeNode: (t) => this.createBridgeNodeFor(t),
      sendBridgeNote: (t, on, pitch, vel, time) => {
        this.bridgeNodes.get(t.id)?.noteEvent(on, pitch, vel, time);
      },
      onStop: () => this.updateTransportUi(),
    });
  }

  // ------------------------------------------------ UI scaffolding

  private buildUi() {
    const tb = el('div', 'toolbar');

    // project menu
    tb.append(btn('☰ Project', (e) => this.projectMenu(e)));
    tb.append(el('div', 'sep'));

    // transport
    this.playBtn = btn('▶', () => this.togglePlay(), 'icon');
    const stopBtn = btn('■', () => { this.engine.stop(); this.engine.setPlayhead(0); this.updateTransportUi(); }, 'icon');
    this.recBtn = btn('●', () => void this.toggleRecord(), 'icon');
    this.recBtn.style.color = '#e05c5c';
    tb.append(this.playBtn, stopBtn, this.recBtn);

    this.timeDisplay = el('div', 'time-display', '1.1.00');
    tb.append(this.timeDisplay);

    // bpm / timesig / snap
    const bpmIn = el('input') as HTMLInputElement; bpmIn.type = 'number'; bpmIn.min = '20'; bpmIn.max = '300'; bpmIn.value = String(this.project.bpm);
    bpmIn.addEventListener('change', () => {
      const v = Math.max(20, Math.min(300, Number(bpmIn.value) || 120));
      this.pushUndo(); this.project.bpm = v; this.engine.applyAllMix(); this.markDirty(); this.refresh();
    });
    const bpmGroup = el('div', 'tb-group'); bpmGroup.append(el('span', '', 'BPM'), bpmIn);
    tb.append(bpmGroup);

    const snapSel = el('select') as HTMLSelectElement;
    for (const [label, v] of [['1/1', 1], ['1/2', 0.5], ['1/4', 0.25], ['1/8', 0.125], ['1/16', 0.0625], ['Off', 0]] as const) {
      const o = el('option', '', 'Snap ' + label) as HTMLOptionElement; o.value = String(v); snapSel.append(o);
    }
    snapSel.value = String(this.project.snap);
    snapSel.addEventListener('change', () => { this.project.snap = Number(snapSel.value); });
    tb.append(snapSel);

    const loopBtn = btn('Loop', () => { this.project.loopEnabled = !this.project.loopEnabled; loopBtn.classList.toggle('active', this.project.loopEnabled); this.markDirty(); });
    loopBtn.classList.toggle('active', this.project.loopEnabled);
    const metBtn = btn('Click', () => { this.engine.metronome = !this.engine.metronome; metBtn.classList.toggle('active', this.engine.metronome); });
    tb.append(loopBtn, metBtn);
    tb.append(el('div', 'sep'));

    tb.append(btn('+ Synth Track', () => this.addTrack('midi')));
    tb.append(btn('+ Audio Track', () => this.addTrack('audio')));
    tb.append(btn('Import Audio', () => this.importAudioDialog()));
    tb.append(el('div', 'sep'));
    tb.append(btn('Export ▾', (e) => this.exportMenu(e)));

    const spacer = el('div'); spacer.style.flex = '1'; tb.append(spacer);

    // bridge status
    this.bridgeDot = el('span', 'bridge-dot');
    this.bridgeLabel = el('span', '', 'Bridge');
    const bridgeBtn = btn('', () => this.bridgeMenu());
    bridgeBtn.append(this.bridgeDot, this.bridgeLabel);
    tb.append(bridgeBtn);

    // main area
    const main = el('div', 'main');
    const tlWrap = el('div', 'timeline-wrap');
    const bottom = el('div', 'bottom-panel');
    const tabs = el('div', 'panel-tabs');
    const body = el('div', 'panel-body');

    this.tabBtns = {};
    for (const [id, label] of [['piano', 'Piano Roll'], ['mixer', 'Mixer'], ['automation', 'Automation']] as const) {
      const b = btn(label, () => this.setTab(id));
      this.tabBtns[id] = b;
      tabs.append(b);
    }
    const pianoBody = el('div'); const mixerBody = el('div'); const autoBody = el('div');
    this.panelBodies = { piano: pianoBody, mixer: mixerBody, automation: autoBody };
    body.append(pianoBody, mixerBody, autoBody);
    bottom.append(tabs, body);
    main.append(tlWrap, bottom);

    const status = el('div', 'statusbar');
    this.statusMsg = el('span', '', 'Ready');
    const spacer2 = el('span', 'spacer');
    const hint = el('span', '', 'Space: play · Ctrl+Z: undo · Ctrl+S: save · Del: delete · Dbl-click: edit clip');
    status.append(this.statusMsg, spacer2, hint);

    this.root.append(tb, main, status);

    this.timeline = new Timeline(this, tlWrap);
    this.pianoRoll = new PianoRoll(this, pianoBody);
    this.mixer = new Mixer(this, mixerBody);
    this.automation = new AutomationEditor(this, autoBody);
    this.setTab('mixer');
  }

  setTab(id: 'piano' | 'mixer' | 'automation') {
    this.bottomTab = id;
    for (const k of Object.keys(this.panelBodies)) {
      this.panelBodies[k].style.display = k === id ? 'block' : 'none';
      this.tabBtns[k].classList.toggle('active', k === id);
    }
    this.refresh();
  }

  status(msg: string) { this.statusMsg.textContent = msg; }

  // ------------------------------------------------ transport

  togglePlay() {
    if (this.engine.playing) { this.engine.stop(); }
    else { void this.engine.play(this.engine.playheadBeats()); }
    this.updateTransportUi();
  }

  private updateTransportUi() {
    this.playBtn.textContent = this.engine.playing ? '⏸' : '▶';
    this.playBtn.classList.toggle('active', this.engine.playing);
    this.recBtn.classList.toggle('rec-active', this.engine.recording);
  }

  async toggleRecord() {
    if (this.engine.recording) {
      const rec = this.engine.stopRecording();
      this.updateTransportUi();
      if (!rec) { toast('録音データがありません', true); return; }
      const armed = this.project.tracks.find(t => t.kind === 'audio' && t.armed) ?? this.armFirstAudioTrack();
      if (!armed) return;
      this.pushUndo();
      const fileId = await this.addAudioFilePcm('Recording ' + new Date().toLocaleTimeString(), rec.channels, rec.sampleRate);
      const dur = rec.channels[0].length / rec.sampleRate;
      const clip: AudioClip = {
        id: uid(), kind: 'audio', start: this.engine.recStartBeat, fileId,
        offset: 0, duration: dur, fadeIn: 0, fadeOut: 0, gain: 1,
        name: 'Take',
      };
      armed.clips.push(clip);
      this.markDirty(); this.refresh();
      toast('録音を配置しました: ' + armed.name);
    } else {
      const armed = this.project.tracks.find(t => t.kind === 'audio' && t.armed) ?? this.armFirstAudioTrack();
      if (!armed) { toast('オーディオトラックがありません', true); return; }
      try {
        await this.engine.startRecording(armed);
        if (!this.engine.playing) void this.engine.play(this.engine.playheadBeats());
        this.updateTransportUi();
        this.status('Recording...');
      } catch (err) {
        toast('マイクにアクセスできません: ' + (err as Error).message, true);
      }
    }
  }

  private armFirstAudioTrack(): Track | null {
    const t = this.project.tracks.find(x => x.kind === 'audio');
    if (t) { t.armed = true; this.refresh(); return t; }
    return null;
  }

  private animate() {
    const beats = this.engine.playheadBeats();
    const bar = Math.floor(beats / this.project.timeSigNum) + 1;
    const beat = Math.floor(beats % this.project.timeSigNum) + 1;
    const sub = Math.floor((beats % 1) * 100);
    this.timeDisplay.textContent = `${bar}.${beat}.${String(sub).padStart(2, '0')}`;
    this.timeline.drawPlayhead();
    if (this.bottomTab === 'piano') this.pianoRoll.drawPlayhead();
    if (this.bottomTab === 'mixer') this.mixer.updateMeters();
    requestAnimationFrame(() => this.animate());
  }

  // ------------------------------------------------ editing helpers

  pushUndo() {
    this.undoStack.push(serializeProject(this.project));
    if (this.undoStack.length > 64) this.undoStack.shift();
    this.redoStack = [];
  }

  undo() {
    const s = this.undoStack.pop(); if (!s) return;
    this.redoStack.push(serializeProject(this.project));
    this.applyProjectJson(s);
  }

  redo() {
    const s = this.redoStack.pop(); if (!s) return;
    this.undoStack.push(serializeProject(this.project));
    this.applyProjectJson(s);
  }

  private applyProjectJson(s: string) {
    const wasPlaying = this.engine.playing;
    if (wasPlaying) this.engine.stop();
    const keep = this.project.id;
    this.project = deserializeProject(s);
    this.project.id = keep;
    this.engine.project = this.project;
    this.engine.rebuildTracks();
    this.validateSelection();
    this.markDirty();
    this.refresh();
  }

  private validateSelection() {
    if (this.selectedTrackId && !this.project.tracks.some(t => t.id === this.selectedTrackId)) {
      this.selectedTrackId = this.project.tracks[0]?.id ?? null;
    }
    if (this.openMidiClipId && !this.findClip(this.openMidiClipId)) this.openMidiClipId = null;
  }

  markDirty() { this.dirty = true; }

  refresh() {
    this.timeline.draw();
    this.pianoRoll.draw();
    this.mixer.rebuild();
    this.automation.draw();
  }

  findClip(id: string): { track: Track; clip: Clip } | null {
    for (const t of this.project.tracks) for (const c of t.clips) if (c.id === id) return { track: t, clip: c };
    return null;
  }

  selectedTrack(): Track | null {
    return this.project.tracks.find(t => t.id === this.selectedTrackId) ?? null;
  }

  snapBeat(b: number): number {
    if (!this.project.snap) return Math.max(0, b);
    return Math.max(0, Math.round(b / this.project.snap) * this.project.snap);
  }

  addTrack(kind: 'audio' | 'midi') {
    this.pushUndo();
    const t = defaultTrack(kind, this.project.tracks.length);
    this.project.tracks.push(t);
    this.engine.rebuildTracks();
    this.selectedTrackId = t.id;
    this.markDirty(); this.refresh();
  }

  deleteTrack(t: Track) {
    this.pushUndo();
    void this.teardownBridgeForTrack(t.id);
    this.project.tracks = this.project.tracks.filter(x => x !== t);
    this.engine.rebuildTracks();
    this.validateSelection();
    this.markDirty(); this.refresh();
  }

  splitClipAt(t: Track, c: Clip, beat: number) {
    if (beat <= c.start) return;
    this.pushUndo();
    if (c.kind === 'audio') {
      const splitSec = beatsToSeconds(beat - c.start, this.project.bpm);
      if (splitSec >= c.duration) return;
      const right: AudioClip = {
        ...c, id: uid(), start: beat,
        offset: c.offset + splitSec, duration: c.duration - splitSec,
        fadeIn: 0, fadeOut: c.fadeOut,
      };
      c.duration = splitSec; c.fadeOut = 0;
      t.clips.push(right);
    } else {
      const rel = beat - c.start;
      if (rel >= c.length) return;
      const right: MidiClip = {
        id: uid(), kind: 'midi', start: beat, length: c.length - rel, name: c.name,
        notes: c.notes.filter(n => n.start >= rel).map(n => ({ ...n, id: uid(), start: n.start - rel })),
      };
      c.notes = c.notes.filter(n => n.start < rel);
      c.length = rel;
      t.clips.push(right);
    }
    this.markDirty(); this.refresh();
  }

  deleteSelectedClips() {
    if (!this.selectedClipIds.size) return;
    this.pushUndo();
    for (const t of this.project.tracks) t.clips = t.clips.filter(c => !this.selectedClipIds.has(c.id));
    this.selectedClipIds.clear();
    if (this.openMidiClipId && !this.findClip(this.openMidiClipId)) this.openMidiClipId = null;
    this.markDirty(); this.refresh();
  }

  // ------------------------------------------------ audio files

  async addAudioFilePcm(name: string, channels: Float32Array[], sampleRate: number): Promise<string> {
    const meta: AudioFileMeta = { id: uid(), name, sampleRate, channels: channels.length, length: channels[0].length };
    this.project.audioFiles.push(meta);
    await db.saveAudioPcm(this.project.id, meta, channels);
    const buf = this.engine.ctx.createBuffer(channels.length, channels[0].length, sampleRate);
    channels.forEach((ch, i) => buf.getChannelData(i).set(ch));
    this.engine.setBuffer(meta.id, buf);
    this.timeline.invalidatePeaks(meta.id);
    return meta.id;
  }

  async importAudioFile(file: File, track: Track | null, atBeat: number) {
    try {
      const ab = await file.arrayBuffer();
      let channels: Float32Array[]; let sampleRate: number;
      try {
        const decoded = await this.engine.ctx.decodeAudioData(ab.slice(0));
        channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i).slice());
        sampleRate = decoded.sampleRate;
      } catch {
        const w = decodeWav(ab);
        channels = w.channels; sampleRate = w.sampleRate;
      }
      this.pushUndo();
      const fileId = await this.addAudioFilePcm(file.name, channels, sampleRate);
      let target = track;
      if (!target || target.kind !== 'audio') {
        target = this.project.tracks.find(t => t.kind === 'audio') ?? null;
        if (!target) { this.project.tracks.push(defaultTrack('audio', this.project.tracks.length)); target = this.project.tracks[this.project.tracks.length - 1]; this.engine.rebuildTracks(); }
      }
      const clip: AudioClip = {
        id: uid(), kind: 'audio', start: this.snapBeat(atBeat), fileId,
        offset: 0, duration: channels[0].length / sampleRate,
        fadeIn: 0, fadeOut: 0, gain: 1, name: file.name.replace(/\.[^.]+$/, ''),
      };
      target.clips.push(clip);
      this.markDirty(); this.refresh();
      toast(`読み込み完了: ${file.name}`);
    } catch (err) {
      toast('読み込み失敗: ' + (err as Error).message, true);
    }
  }

  importAudioDialog() {
    pickFile('audio/*,.wav,.mp3,.ogg,.flac', (f) => void this.importAudioFile(f, this.selectedTrack(), this.engine.playheadBeats()));
  }

  // ------------------------------------------------ project persistence

  async saveProject(auto = false) {
    try {
      await db.saveProjectRecord(this.project);
      this.dirty = false;
      if (!auto) toast('保存しました: ' + this.project.name);
      this.status('Saved ' + new Date().toLocaleTimeString());
    } catch (err) {
      if (!auto) toast('保存失敗: ' + (err as Error).message, true);
    }
  }

  async loadProjectById(id: string) {
    const p = await db.loadProjectRecord(id);
    if (!p) { toast('プロジェクトが見つかりません', true); return; }
    await this.switchProject(p, false);
  }

  private async switchProject(p: Project, isNew: boolean) {
    this.engine.stop();
    for (const [tid] of this.bridgeNodes) await this.teardownBridgeForTrack(tid);
    this.project = p;
    this.engine.project = p;
    this.engine.buffers.clear();
    this.undoStack = []; this.redoStack = [];
    this.selectedClipIds.clear();
    this.openMidiClipId = null;
    this.selectedTrackId = p.tracks[0]?.id ?? null;
    if (!isNew) {
      for (const meta of p.audioFiles) {
        const rec = await db.loadAudioPcm(p.id, meta.id);
        if (rec) {
          const buf = this.engine.ctx.createBuffer(rec.channels.length, rec.channels[0].length, meta.sampleRate);
          rec.channels.forEach((ch, i) => buf.getChannelData(i).set(ch));
          this.engine.setBuffer(meta.id, buf);
        }
      }
    }
    this.engine.rebuildTracks();
    // restore bridge plugins
    if (this.bridge.connected) await this.restoreBridgePlugins();
    this.timeline.invalidatePeaks(null);
    this.dirty = false;
    this.refresh();
    toast('プロジェクト: ' + p.name);
  }

  projectMenu(e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    contextMenu(r.left, r.bottom + 2, [
      ['New Project', () => void this.switchProject(defaultProject(), true)],
      ['Open…', () => this.openDialog()],
      ['Save (Ctrl+S)', () => void this.saveProject()],
      ['Rename…', () => this.renameDialog()],
      'sep',
      ['Export Project File (.wdaw)', () => void this.exportProjectFile()],
      ['Import Project File…', () => this.importProjectFile()],
    ]);
  }

  private renameDialog() {
    modal('Rename Project', (body, close) => {
      const inp = el('input') as HTMLInputElement; inp.type = 'text'; inp.value = this.project.name;
      body.append(inp, btn('OK', () => { this.project.name = inp.value || 'Untitled'; this.markDirty(); close(); }));
    });
  }

  private openDialog() {
    modal('Open Project', async (body, close) => {
      const items = await db.listProjects();
      if (!items.length) { body.append(el('div', '', '保存済みプロジェクトはありません')); return; }
      for (const it of items) {
        const row = el('div', 'list-item');
        row.append(el('span', '', it.name), el('span', 'dim', new Date(it.modified).toLocaleString()));
        row.addEventListener('click', () => { close(); void this.loadProjectById(it.id); });
        const delBtn = btn('✕', (ev) => { ev.stopPropagation(); void db.deleteProjectRecord(it.id).then(() => db.deleteProjectAudio(it.id)); row.remove(); });
        row.append(delBtn);
        body.append(row);
      }
    });
  }

  // .wdaw container: "WDAW1" magic + u32 jsonLen + json + PCM blocks
  async exportProjectFile() {
    const enc = new TextEncoder();
    const pcmBlocks: { id: string; channels: Float32Array[] }[] = [];
    for (const meta of this.project.audioFiles) {
      const rec = await db.loadAudioPcm(this.project.id, meta.id);
      if (rec) pcmBlocks.push({ id: meta.id, channels: rec.channels });
    }
    const json = enc.encode(serializeProject(this.project));
    let size = 5 + 4 + json.length;
    for (const b of pcmBlocks) size += 4 + b.id.length + 4 + 4 + b.channels.reduce((a, c) => a + c.length * 4, 0);
    const out = new ArrayBuffer(size);
    const v = new DataView(out); const u8 = new Uint8Array(out);
    u8.set(enc.encode('WDAW1'), 0);
    v.setUint32(5, json.length, true);
    u8.set(json, 9);
    let off = 9 + json.length;
    for (const b of pcmBlocks) {
      const idb = enc.encode(b.id);
      v.setUint32(off, idb.length, true); off += 4;
      u8.set(idb, off); off += idb.length;
      v.setUint32(off, b.channels.length, true); off += 4;
      v.setUint32(off, b.channels[0].length, true); off += 4;
      for (const ch of b.channels) {
        u8.set(new Uint8Array(ch.buffer, ch.byteOffset, ch.byteLength), off);
        off += ch.byteLength;
      }
    }
    download(this.project.name + '.wdaw', out);
  }

  importProjectFile() {
    pickFile('.wdaw', async (f) => {
      try {
        const ab = await f.arrayBuffer();
        const dec = new TextDecoder(); const v = new DataView(ab); const u8 = new Uint8Array(ab);
        if (dec.decode(u8.subarray(0, 5)) !== 'WDAW1') throw new Error('bad file');
        const jsonLen = v.getUint32(5, true);
        const p = deserializeProject(dec.decode(u8.subarray(9, 9 + jsonLen)));
        p.id = uid();
        let off = 9 + jsonLen;
        const pcm = new Map<string, Float32Array[]>();
        while (off < ab.byteLength) {
          const idLen = v.getUint32(off, true); off += 4;
          const id = dec.decode(u8.subarray(off, off + idLen)); off += idLen;
          const nCh = v.getUint32(off, true); off += 4;
          const frames = v.getUint32(off, true); off += 4;
          const chans: Float32Array[] = [];
          for (let c = 0; c < nCh; c++) { chans.push(new Float32Array(ab.slice(off, off + frames * 4))); off += frames * 4; }
          pcm.set(id, chans);
        }
        for (const meta of p.audioFiles) {
          const chans = pcm.get(meta.id);
          if (chans) await db.saveAudioPcm(p.id, meta, chans);
        }
        await db.saveProjectRecord(p);
        await this.switchProject(p, false);
      } catch (err) {
        toast('インポート失敗: ' + (err as Error).message, true);
      }
    });
  }

  // ------------------------------------------------ export

  exportMenu(e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    contextMenu(r.left, r.bottom + 2, [
      ['Export WAV (Master)', () => void this.exportWav(false)],
      ['Export Stems (per track)', () => void this.exportWav(true)],
    ]);
  }

  private bridgeBaker() {
    if (!this.bridge.connected) return null;
    return async (inp: import('../audio/render').BridgeBakeInput): Promise<[Float32Array, Float32Array]> => {
      const slot = inp.track.bridgeSlot!;
      // capture current live state so the bake matches what you hear
      const live = this.bridgeNodes.get(inp.track.id);
      if (live) {
        try { slot.state = (await this.bridge.getState(live.instance)).state; } catch { /* keep old */ }
      }
      return bridgeBake(this.bridge, slot.pluginId, slot.state, inp.sampleRate, inp.input, inp.notes);
    };
  }

  async exportWav(stems: boolean) {
    try {
      this.status('Rendering...');
      toast(stems ? 'ステムを書き出し中…' : 'WAVを書き出し中…');
      const baker = this.bridgeBaker();
      if (!stems) {
        const buf = await renderProject(this.project, this.engine.buffers, { bridgeBaker: baker });
        const wav = encodeWav([buf.getChannelData(0), buf.getChannelData(1)], buf.sampleRate);
        download(this.project.name + '.wav', wav, 'audio/wav');
      } else {
        const list = await renderStems(this.project, this.engine.buffers, { bridgeBaker: baker });
        for (const { track, buffer } of list) {
          const wav = encodeWav([buffer.getChannelData(0), buffer.getChannelData(1)], buffer.sampleRate);
          download(`${this.project.name} - ${track.name}.wav`, wav, 'audio/wav');
          await new Promise(res => setTimeout(res, 400));
        }
      }
      this.status('Export done');
      toast('書き出し完了');
    } catch (err) {
      toast('書き出し失敗: ' + (err as Error).message, true);
      this.status('Export failed');
    }
  }

  // ------------------------------------------------ bridge

  private updateBridgeUi() {
    this.bridgeDot.className = 'bridge-dot ' + this.bridge.status;
    this.bridgeLabel.textContent = this.bridge.connected ? 'Bridge ✓' : 'Bridge';
    if (this.bridge.connected) {
      void this.restoreBridgePlugins();
      toast('Bridge に接続しました — VST3/ARA が使用可能です');
    }
    this.mixer.rebuild();
  }

  bridgeMenu() {
    if (!this.bridge.connected) {
      modal('WaveDAW Bridge', (body) => {
        body.append(el('div', '', 'ネイティブ VST3 / ARA2 プラグインを使うには、Windows 用の WaveDAW Bridge を起動してください。'));
        const p = el('div', '', 'bridge/ ディレクトリで cargo run --release を実行するか、wave-bridge.exe を起動します。接続先: ws://127.0.0.1:17890');
        p.style.marginTop = '8px'; p.style.color = '#7d8494';
        body.append(p);
        const p2 = el('div', '', 'Chrome/Edge では「ローカルネットワークへのアクセス」の許可を求められます。「許可」を選択してください。ブロックした場合はアドレスバー左の設定から変更できます。');
        p2.style.marginTop = '8px'; p2.style.color = '#7d8494';
        body.append(p2);
        body.append(btn('再接続', () => this.bridge.connect()));
      });
    } else {
      modal('Bridge Plugins', async (body) => {
        try {
          const plugins = await this.bridge.listPlugins();
          const rescan = btn('Rescan', async () => { await this.bridge.listPlugins(true); toast('再スキャンしました'); });
          body.append(rescan);
          for (const p of plugins) {
            const row = el('div', 'list-item');
            row.append(el('span', '', `${p.name}  ${p.hasAra ? '[ARA]' : ''} ${p.isInstrument ? '[Inst]' : '[FX]'}`), el('span', 'dim', p.vendor));
            body.append(row);
          }
        } catch (err) { body.append(el('div', '', String(err))); }
      });
    }
  }

  /** Called by engine during rebuildTracks for tracks with a bridgeSlot. */
  private createBridgeNodeFor(t: Track): AudioNode | null {
    return this.bridgeNodes.get(t.id)?.node ?? null;
  }

  async attachBridgePlugin(t: Track, plugin: BridgePluginInfo, kind: 'instrument' | 'fx') {
    if (!this.bridge.connected) { toast('Bridge 未接続です', true); return; }
    try {
      await this.engine.ctx.audioWorklet.addModule(new URL('../worklets/io-worklet.js', import.meta.url));
      await this.teardownBridgeForTrack(t.id);
      const info = await this.bridge.createInstance(plugin.id, this.engine.ctx.sampleRate);
      const node = new BridgeTrackNode(this.engine.ctx, this.bridge, info.instance);
      node.getTransport = () => [this.engine.playing, this.engine.playheadBeats() * (60 / this.project.bpm) * this.engine.ctx.sampleRate];
      this.bridgeNodes.set(t.id, node);
      this.pushUndo();
      t.bridgeSlot = { id: uid(), pluginId: plugin.id, name: plugin.name, kind, bypass: false };
      if (t.bridgeSlot.state) await this.bridge.setState(info.instance, t.bridgeSlot.state);
      this.engine.rebuildTracks();
      this.markDirty(); this.refresh();
      toast(`${plugin.name} を ${t.name} に挿入しました`);
    } catch (err) {
      toast('プラグイン挿入失敗: ' + (err as Error).message, true);
    }
  }

  async detachBridgePlugin(t: Track) {
    this.pushUndo();
    await this.teardownBridgeForTrack(t.id);
    t.bridgeSlot = null;
    this.engine.rebuildTracks();
    this.markDirty(); this.refresh();
  }

  private async teardownBridgeForTrack(trackId: string) {
    const node = this.bridgeNodes.get(trackId);
    if (node) {
      node.dispose();
      this.bridgeNodes.delete(trackId);
      try { await this.bridge.destroyInstance(node.instance); } catch { /* bridge gone */ }
    }
    const araInst = this.araInstances.get(trackId);
    if (araInst !== undefined) {
      this.araInstances.delete(trackId);
      this.araSyncedTracks.delete(trackId);
      try { await this.bridge.destroyInstance(araInst); } catch { /* noop */ }
    }
  }

  /** Save plugin states into the project (called before project save). */
  async captureBridgeStates() {
    for (const t of this.project.tracks) {
      const node = this.bridgeNodes.get(t.id);
      if (node && t.bridgeSlot) {
        try { t.bridgeSlot.state = (await this.bridge.getState(node.instance)).state; } catch { /* noop */ }
      }
      const araInst = this.araInstances.get(t.id);
      if (araInst !== undefined && t.araSlot) {
        try { t.araSlot.archive = (await this.bridge.araArchive(araInst)).archive; } catch { /* noop */ }
      }
    }
  }

  /** Recreate bridge instances after connect / project load. */
  async restoreBridgePlugins() {
    for (const t of this.project.tracks) {
      if (t.bridgeSlot && !this.bridgeNodes.has(t.id)) {
        try {
          await this.engine.ctx.audioWorklet.addModule(new URL('../worklets/io-worklet.js', import.meta.url));
          const info = await this.bridge.createInstance(t.bridgeSlot.pluginId, this.engine.ctx.sampleRate);
          if (t.bridgeSlot.state) await this.bridge.setState(info.instance, t.bridgeSlot.state);
          const node = new BridgeTrackNode(this.engine.ctx, this.bridge, info.instance);
          node.getTransport = () => [this.engine.playing, this.engine.playheadBeats() * (60 / this.project.bpm) * this.engine.ctx.sampleRate];
          this.bridgeNodes.set(t.id, node);
        } catch (err) {
          toast(`${t.bridgeSlot.name} を復元できません: ${(err as Error).message}`, true);
        }
      }
      if (t.araSlot && !this.araInstances.has(t.id)) {
        try { await this.setupAraForTrack(t, t.araSlot.pluginId, t.araSlot.archive); } catch (err) {
          toast(`ARA 復元失敗: ${(err as Error).message}`, true);
        }
      }
    }
    this.engine.rebuildTracks();
    this.mixer.rebuild();
  }

  /** Attach an ARA plugin to an audio track: upload sources, place regions, stream playback. */
  async setupAraForTrack(t: Track, pluginId: string, archive?: string) {
    if (!this.bridge.connected) { toast('Bridge 未接続です', true); return; }
    await this.engine.ctx.audioWorklet.addModule(new URL('../worklets/io-worklet.js', import.meta.url));
    const sr = this.engine.ctx.sampleRate;
    const info = await this.bridge.araCreate(pluginId, sr);
    this.araInstances.set(t.id, info.instance);
    // upload each referenced audio file as an ARA audio source
    const fileIds = new Set(t.clips.filter(c => c.kind === 'audio').map(c => (c as AudioClip).fileId));
    for (const fid of fileIds) {
      const buf = this.engine.buffers.get(fid);
      const meta = this.project.audioFiles.find(f => f.id === fid);
      if (!buf || !meta) continue;
      const chans = Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i));
      await this.bridge.araAddSource(info.instance, fid, meta.name, buf.sampleRate, chans);
    }
    if (archive) await this.bridge.araRestore(info.instance, archive);
    await this.syncAraRegions(t);
    // playback node (region audio comes from the plugin, so mute web-side clip playback)
    const node = new BridgeTrackNode(this.engine.ctx, this.bridge, info.instance);
    node.getTransport = () => [this.engine.playing, this.engine.playheadBeats() * (60 / this.project.bpm) * sr];
    this.bridgeNodes.set(t.id, node);
    if (!t.araSlot) {
      this.pushUndo();
      const plugins = await this.bridge.listPlugins();
      const p = plugins.find(x => x.id === pluginId);
      t.araSlot = { id: uid(), pluginId, name: p?.name ?? 'ARA' };
    }
    this.engine.rebuildTracks();
    const n = this.engine.tracks.get(t.id);
    if (n) n.clipBus.gain.value = 0; // ARA renders the clips; keep bus silent
    this.markDirty(); this.refresh();
    toast(`ARA: ${t.araSlot.name} が ${t.name} を参照しています`);
  }

  async syncAraRegions(t: Track) {
    const inst = this.araInstances.get(t.id);
    if (inst === undefined) return;
    await this.bridge.araClearRegions(inst);
    for (const c of t.clips) {
      if (c.kind !== 'audio') continue;
      const startSec = beatsToSeconds(c.start, this.project.bpm);
      await this.bridge.araPlaceRegion(inst, c.fileId, startSec, c.duration, c.offset);
    }
  }

  async detachAra(t: Track) {
    this.pushUndo();
    await this.teardownBridgeForTrack(t.id);
    t.araSlot = null;
    this.engine.rebuildTracks();
    this.markDirty(); this.refresh();
  }

  // ------------------------------------------------ keyboard

  private onKey(e: KeyboardEvent) {
    if ((e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).tagName === 'SELECT') return;
    if (e.code === 'Space') { e.preventDefault(); this.togglePlay(); }
    else if (e.ctrlKey && e.key === 'z') { e.preventDefault(); this.undo(); }
    else if (e.ctrlKey && (e.key === 'y' || (e.shiftKey && e.key === 'Z'))) { e.preventDefault(); this.redo(); }
    else if (e.ctrlKey && e.key === 's') {
      e.preventDefault();
      void this.captureBridgeStates().then(() => this.saveProject());
    }
    else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (this.bottomTab === 'piano') this.pianoRoll.deleteSelected();
      else this.deleteSelectedClips();
    }
    else if (e.key === 'Home') { this.engine.setPlayhead(0); }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const step = e.shiftKey ? this.project.timeSigNum : (this.project.snap || 1);
      const dir = e.key === 'ArrowRight' ? 1 : -1;
      const cur = this.engine.playheadBeats();
      const next = Math.max(0, Math.round((cur + dir * step) / step) * step);
      this.engine.setPlayhead(next);
      this.timeline.drawPlayhead();
      if (this.bottomTab === 'piano') this.pianoRoll.drawPlayhead();
    }
  }
}
