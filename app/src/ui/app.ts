// Application shell: state, toolbar, panels, project management, bridge glue.

import {
  Project, Track, Clip, MidiClip, AudioClip, defaultProject, defaultTrack, uid,
  serializeProject, deserializeProject, beatsToSeconds, AudioFileMeta, parseVstAutoParam,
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
import { localizeElement, t as tr } from '../i18n';
import { createPreferencesControls } from './help';
import { ComputerKeyboardInput, isTextEntryTarget } from './computer-keyboard';

export class App {
  project: Project;
  engine: Engine;
  bridge = new BridgeClient();
  bridgeNodes = new Map<string, BridgeTrackNode>();
  araNodes = new Map<string, BridgeTrackNode>();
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
  private computerKeyboard!: ComputerKeyboardInput<Track>;
  dirty = false;

  constructor(root: HTMLElement) {
    this.root = root;
    this.project = defaultProject();
    this.selectedTrackId = this.project.tracks[0].id;
    this.engine = this.makeEngine();
    this.buildUi();
    this.computerKeyboard = new ComputerKeyboardInput<Track>({
      getTarget: () => {
        const track = this.selectedTrack();
        return track?.kind === 'midi' ? track : null;
      },
      noteOn: (track, pitch, velocity) => this.engine.noteOn(track, pitch, velocity),
      noteOff: (track, pitch) => this.engine.noteOff(track, pitch),
      activePitchesChanged: pitches => this.pianoRoll.setComputerKeyboardPitches(pitches),
      octaveChanged: octave => this.status(tr('status.keyboardOctave', { octave })),
    });
    this.bridge.onStatus = () => this.updateBridgeUi();
    this.bridge.connect();
    setInterval(() => { if (this.bridge.status === 'disconnected') this.bridge.connect(); }, 5000);
    setInterval(() => { if (this.dirty) void this.saveProject(true); }, 20000);
    requestAnimationFrame(() => this.animate());
    addEventListener('keydown', (e) => this.onKey(e));
    addEventListener('keyup', (e) => this.onKeyUp(e));
    addEventListener('blur', () => this.computerKeyboard.releaseAll());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.computerKeyboard.releaseAll();
    });
    addEventListener('wave-daw:language-change', () => this.refresh());
    addEventListener('beforeunload', (e) => { if (this.dirty) { e.preventDefault(); } });
  }

  private makeEngine(): Engine {
    return new Engine(this.project, {
      createBridgeNode: (t) => this.createBridgeNodeFor(t),
      sendBridgeNote: (t, on, pitch, vel, time) => {
        this.bridgeNodes.get(t.id)?.noteEvent(on, pitch, vel, time);
      },
      sendBridgeParam: (t, slotId, parameterId, value, time) => {
        const index = t.bridgeSlots.findIndex(s => s.id === slotId);
        if (index >= 0) this.bridgeNodes.get(t.id)?.parameterEvent(index, parameterId, value, time);
      },
      onStop: () => this.updateTransportUi(),
    });
  }

  // ------------------------------------------------ UI scaffolding

  private buildUi() {
    const tb = el('div', 'toolbar');

    // project menu
    tb.append(localizeElement(btn(tr('app.project'), (e) => this.projectMenu(e)), 'app.project'));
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
    const bpmGroup = el('div', 'tb-group'); bpmGroup.append(localizeElement(el('span'), 'app.bpm'), bpmIn);
    tb.append(bpmGroup);

    const snapSel = el('select') as HTMLSelectElement;
    for (const [label, v] of [['1/1', 1], ['1/2', 0.5], ['1/4', 0.25], ['1/8', 0.125], ['1/16', 0.0625], ['Off', 0]] as const) {
      const o = localizeElement(el('option') as HTMLOptionElement, 'app.snap', { value: label }); o.value = String(v); snapSel.append(o);
    }
    snapSel.value = String(this.project.snap);
    snapSel.addEventListener('change', () => { this.project.snap = Number(snapSel.value); });
    tb.append(snapSel);

    const loopBtn = localizeElement(btn(tr('app.loop'), () => { this.project.loopEnabled = !this.project.loopEnabled; loopBtn.classList.toggle('active', this.project.loopEnabled); this.markDirty(); }), 'app.loop');
    loopBtn.classList.toggle('active', this.project.loopEnabled);
    const metBtn = localizeElement(btn(tr('app.click'), () => { this.engine.metronome = !this.engine.metronome; metBtn.classList.toggle('active', this.engine.metronome); }), 'app.click');
    tb.append(loopBtn, metBtn);
    tb.append(el('div', 'sep'));

    tb.append(localizeElement(btn(tr('app.addSynth'), () => this.addTrack('midi')), 'app.addSynth'));
    tb.append(localizeElement(btn(tr('app.addAudio'), () => this.addTrack('audio')), 'app.addAudio'));
    tb.append(localizeElement(btn(tr('app.importAudio'), () => this.importAudioDialog()), 'app.importAudio'));
    tb.append(el('div', 'sep'));
    tb.append(localizeElement(btn(tr('app.export'), (e) => this.exportMenu(e)), 'app.export'));

    const spacer = el('div'); spacer.style.flex = '1'; tb.append(spacer);

    // bridge status
    this.bridgeDot = el('span', 'bridge-dot');
    this.bridgeLabel = localizeElement(el('span'), 'app.bridge');
    const bridgeBtn = btn('', () => this.bridgeMenu());
    bridgeBtn.append(this.bridgeDot, this.bridgeLabel);
    tb.append(bridgeBtn, createPreferencesControls());

    // main area
    const main = el('div', 'main');
    const tlWrap = el('div', 'timeline-wrap');
    const bottom = el('div', 'bottom-panel');
    const tabs = el('div', 'panel-tabs');
    const body = el('div', 'panel-body');

    this.tabBtns = {};
    for (const [id, label] of [['piano', 'app.pianoRoll'], ['mixer', 'app.mixer'], ['automation', 'app.automation']] as const) {
      const b = localizeElement(btn(tr(label), () => this.setTab(id)), label);
      this.tabBtns[id] = b;
      tabs.append(b);
    }
    const pianoBody = el('div'); const mixerBody = el('div'); const autoBody = el('div');
    this.panelBodies = { piano: pianoBody, mixer: mixerBody, automation: autoBody };
    body.append(pianoBody, mixerBody, autoBody);
    bottom.append(tabs, body);
    main.append(tlWrap, bottom);

    const status = el('div', 'statusbar');
    this.statusMsg = localizeElement(el('span'), 'app.ready');
    const spacer2 = el('span', 'spacer');
    const hint = localizeElement(el('span'), 'app.shortHint');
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
      if (!rec) { toast(tr('toast.noRecording'), true); return; }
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
      toast(tr('toast.recordingPlaced', { name: armed.name }));
    } else {
      const armed = this.project.tracks.find(t => t.kind === 'audio' && t.armed) ?? this.armFirstAudioTrack();
      if (!armed) { toast(tr('toast.noAudioTrack'), true); return; }
      try {
        await this.engine.startRecording(armed);
        if (!this.engine.playing) void this.engine.play(this.engine.playheadBeats());
        this.updateTransportUi();
        this.status(tr('status.recording'));
      } catch (err) {
        toast(tr('toast.micFailed', { error: (err as Error).message }), true);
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
    this.computerKeyboard.releaseAll();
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
    this.computerKeyboard.releaseAll();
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
      toast(tr('toast.importComplete', { name: file.name }));
    } catch (err) {
      toast(tr('toast.importFailed', { error: (err as Error).message }), true);
    }
  }

  importAudioDialog() {
    pickFile('audio/*,.wav,.mp3,.ogg,.flac', (f) => void this.importAudioFile(f, this.selectedTrack(), this.engine.playheadBeats()));
  }

  // ------------------------------------------------ project persistence

  async saveProject(auto = false) {
    try {
      if (this.bridge.connected) await this.captureBridgeStates();
      await db.saveProjectRecord(this.project);
      this.dirty = false;
      if (!auto) toast(tr('toast.saved', { name: this.project.name }));
      this.status(tr('status.saved', { time: new Date().toLocaleTimeString() }));
    } catch (err) {
      if (!auto) toast(tr('toast.saveFailed', { error: (err as Error).message }), true);
    }
  }

  async loadProjectById(id: string) {
    const p = await db.loadProjectRecord(id);
    if (!p) { toast(tr('toast.projectMissing'), true); return; }
    await this.switchProject(p, false);
  }

  private async switchProject(p: Project, isNew: boolean) {
    this.computerKeyboard.releaseAll();
    this.engine.stop();
    const externalTrackIds = new Set([...this.bridgeNodes.keys(), ...this.araNodes.keys()]);
    for (const tid of externalTrackIds) await this.teardownBridgeForTrack(tid);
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
    toast(tr('toast.projectOpened', { name: p.name }));
  }

  projectMenu(e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    contextMenu(r.left, r.bottom + 2, [
      [tr('project.new'), () => void this.switchProject(defaultProject(), true)],
      [tr('project.open'), () => this.openDialog()],
      [tr('project.save'), () => void this.saveProject()],
      [tr('project.rename'), () => this.renameDialog()],
      'sep',
      [tr('project.exportFile'), () => void this.exportProjectFile()],
      [tr('project.importFile'), () => this.importProjectFile()],
    ]);
  }

  private renameDialog() {
    modal(tr('project.renameTitle'), (body, close) => {
      const inp = el('input') as HTMLInputElement; inp.type = 'text'; inp.value = this.project.name;
      body.append(inp, btn(tr('common.ok'), () => { this.project.name = inp.value || tr('project.untitled'); this.markDirty(); close(); }));
    });
  }

  private openDialog() {
    modal(tr('project.openTitle'), async (body, close) => {
      const items = await db.listProjects();
      if (!items.length) { body.append(el('div', '', tr('project.empty'))); return; }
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
    if (this.bridge.connected) await this.captureBridgeStates();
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
        toast(tr('toast.importFailed', { error: (err as Error).message }), true);
      }
    });
  }

  // ------------------------------------------------ export

  exportMenu(e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    contextMenu(r.left, r.bottom + 2, [
      [tr('export.master'), () => void this.exportWav(false)],
      [tr('export.stems'), () => void this.exportWav(true)],
    ]);
  }

  private bridgeBaker() {
    if (!this.bridge.connected) return null;
    return async (inp: import('../audio/render').BridgeBakeInput): Promise<[Float32Array, Float32Array]> => {
      // capture current live state so the bake matches what you hear
      const live = this.bridgeNodes.get(inp.track.id);
      if (live) {
        try {
          const { states } = await this.bridge.getChainState(live.instance);
          states.forEach((state, index) => { if (state && inp.track.bridgeSlots[index]) inp.track.bridgeSlots[index].state = state; });
        } catch { /* keep saved states */ }
      }
      return bridgeBake(this.bridge, inp.track.bridgeSlots, inp.sampleRate, inp.input, inp.notes, inp.parameterEvents);
    };
  }

  async exportWav(stems: boolean) {
    try {
      this.status(tr('status.rendering'));
      toast(stems ? tr('toast.exportingStems') : tr('toast.exportingWav'));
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
      this.status(tr('status.exportDone'));
      toast(tr('toast.exportComplete'));
    } catch (err) {
      toast(tr('toast.exportFailed', { error: (err as Error).message }), true);
      this.status(tr('status.exportFailed'));
    }
  }

  // ------------------------------------------------ bridge

  private updateBridgeUi() {
    this.bridgeDot.className = 'bridge-dot ' + this.bridge.status;
    localizeElement(this.bridgeLabel, this.bridge.connected ? 'app.bridgeConnected' : 'app.bridge');
    if (this.bridge.connected) {
      void this.restoreBridgePlugins();
      toast(tr('toast.bridgeConnected'));
    }
    this.mixer.rebuild();
  }

  bridgeMenu() {
    if (!this.bridge.connected) {
      modal(tr('bridge.title'), (body) => {
        body.append(el('div', '', tr('bridge.instructions')));
        const p = el('div', '', tr('bridge.runInstructions'));
        p.style.marginTop = '8px'; p.style.color = '#7d8494';
        body.append(p);
        const p2 = el('div', '', tr('bridge.localNetwork'));
        p2.style.marginTop = '8px'; p2.style.color = '#7d8494';
        body.append(p2);
        body.append(btn(tr('common.reconnect'), () => this.bridge.connect()));
      });
    } else {
      modal(tr('bridge.pluginsTitle'), async (body) => {
        try {
          const plugins = await this.bridge.listPlugins();
          const rescan = btn(tr('common.rescan'), async () => { await this.bridge.listPlugins(true); toast(tr('toast.rescanned')); });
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

  /** Route ARA playback through the VST chain when both are present. */
  private createBridgeNodeFor(t: Track): AudioNode | { input: AudioNode; output: AudioNode } | null {
    const vst = this.bridgeNodes.get(t.id)?.node;
    const ara = this.araNodes.get(t.id)?.node;
    try { vst?.disconnect(); } catch { /* not connected */ }
    try { ara?.disconnect(); } catch { /* not connected */ }
    if (ara && vst) { ara.connect(vst); return { input: ara, output: vst }; }
    return vst ?? ara ?? null;
  }

  private async startBridgeChain(t: Track): Promise<void> {
    if (!t.bridgeSlots.length) return;
    await this.engine.ctx.audioWorklet.addModule(new URL('../worklets/io-worklet.js', import.meta.url));
    const info = await this.bridge.createChain(t.bridgeSlots.map(s => s.pluginId), this.engine.ctx.sampleRate);
    try {
      if (t.bridgeSlots.some(s => !!s.state)) await this.bridge.setChainState(info.instance, t.bridgeSlots.map(s => s.state));
      for (let i = 0; i < t.bridgeSlots.length; i++) {
        if (t.bridgeSlots[i].bypass) await this.bridge.setPluginBypass(info.instance, i, true);
        t.bridgeSlots[i].parameters = await this.bridge.getParameters(info.instance, i);
      }
      const node = new BridgeTrackNode(this.engine.ctx, this.bridge, info.instance);
      node.getTransport = () => [this.engine.playing, this.engine.playheadBeats() * (60 / this.project.bpm) * this.engine.ctx.sampleRate];
      this.bridgeNodes.set(t.id, node);
    } catch (error) {
      try { await this.bridge.destroyInstance(info.instance); } catch { /* noop */ }
      throw error;
    }
  }

  private async captureVstStates(t: Track): Promise<void> {
    const node = this.bridgeNodes.get(t.id); if (!node) return;
    try {
      const { states } = await this.bridge.getChainState(node.instance);
      states.forEach((state, index) => { if (state && t.bridgeSlots[index]) t.bridgeSlots[index].state = state; });
    } catch { /* keep last saved states */ }
  }

  private async rebuildBridgeChain(t: Track): Promise<void> {
    await this.teardownVstForTrack(t.id);
    if (t.bridgeSlots.length) await this.startBridgeChain(t);
    this.engine.rebuildTracks();
  }

  async attachBridgePlugin(t: Track, plugin: BridgePluginInfo, kind: 'instrument' | 'fx') {
    if (!this.bridge.connected) { toast(tr('toast.bridgeDisconnected'), true); return; }
    if (kind === 'instrument' && t.bridgeSlots.length) { toast(tr('toast.instrumentFirst'), true); return; }
    let previous = t.bridgeSlots.map(s => ({ ...s, parameters: s.parameters?.map(p => ({ ...p })) }));
    try {
      await this.captureVstStates(t);
      previous = t.bridgeSlots.map(s => ({ ...s, parameters: s.parameters?.map(p => ({ ...p })) }));
      this.pushUndo();
      t.bridgeSlots.push({ id: uid(), pluginId: plugin.id, name: plugin.name, kind, bypass: false });
      await this.rebuildBridgeChain(t);
      this.markDirty(); this.refresh();
      toast(tr('toast.pluginInserted', { plugin: plugin.name, track: t.name }));
    } catch (err) {
      t.bridgeSlots = previous;
      try { await this.rebuildBridgeChain(t); } catch { /* original chain may also be unavailable */ }
      toast(tr('toast.pluginInsertFailed', { error: (err as Error).message }), true);
    }
  }

  async detachBridgePlugin(t: Track, slotId?: string) {
    await this.captureVstStates(t);
    this.pushUndo();
    const removeId = slotId ?? t.bridgeSlots[0]?.id;
    t.bridgeSlots = t.bridgeSlots.filter(s => s.id !== removeId);
    t.automation = t.automation.filter(l => parseVstAutoParam(l.param)?.slotId !== removeId);
    await this.rebuildBridgeChain(t);
    this.markDirty(); this.refresh();
  }

  async moveBridgePlugin(t: Track, slotId: string, delta: -1 | 1) {
    const from = t.bridgeSlots.findIndex(s => s.id === slotId); if (from < 0) return;
    const to = Math.max(0, Math.min(t.bridgeSlots.length - 1, from + delta)); if (to === from) return;
    if (t.bridgeSlots[from].kind === 'instrument' && to !== 0) return;
    if (t.bridgeSlots[to].kind === 'instrument' && from !== 0) return;
    await this.captureVstStates(t); this.pushUndo();
    const [slot] = t.bridgeSlots.splice(from, 1); t.bridgeSlots.splice(to, 0, slot);
    await this.rebuildBridgeChain(t); this.markDirty(); this.refresh();
  }

  async setBridgePluginBypass(t: Track, slotId: string, bypass: boolean) {
    const index = t.bridgeSlots.findIndex(s => s.id === slotId); if (index < 0) return;
    const previous = t.bridgeSlots[index].bypass;
    t.bridgeSlots[index].bypass = bypass;
    const node = this.bridgeNodes.get(t.id);
    try { if (node) await this.bridge.setPluginBypass(node.instance, index, bypass); }
    catch (error) { t.bridgeSlots[index].bypass = previous; toast(String(error), true); }
    this.markDirty(); this.refresh();
  }

  private async teardownVstForTrack(trackId: string) {
    const node = this.bridgeNodes.get(trackId); if (!node) return;
    node.dispose(); this.bridgeNodes.delete(trackId);
    try { await this.bridge.destroyInstance(node.instance); } catch { /* bridge gone */ }
  }

  private async teardownAraForTrack(trackId: string) {
    const node = this.araNodes.get(trackId);
    if (node) { node.dispose(); this.araNodes.delete(trackId); }
    const instance = this.araInstances.get(trackId);
    if (instance === undefined) return;
    this.araInstances.delete(trackId); this.araSyncedTracks.delete(trackId);
    try { await this.bridge.destroyInstance(instance); } catch { /* bridge gone */ }
  }

  private async teardownBridgeForTrack(trackId: string) {
    await this.teardownVstForTrack(trackId);
    await this.teardownAraForTrack(trackId);
  }

  /** Save plugin states into the project (called before project save). */
  async captureBridgeStates() {
    for (const t of this.project.tracks) {
      await this.captureVstStates(t);
      const araInst = this.araInstances.get(t.id);
      if (araInst !== undefined && t.araSlot) {
        try { t.araSlot.archive = (await this.bridge.araArchive(araInst)).archive; } catch { /* noop */ }
      }
    }
  }

  /** Recreate bridge instances after connect / project load. */
  async restoreBridgePlugins() {
    for (const t of this.project.tracks) {
      if (t.bridgeSlots.length && !this.bridgeNodes.has(t.id)) {
        try { await this.startBridgeChain(t); }
        catch (err) { toast(tr('toast.pluginRestoreFailed', { plugin: t.bridgeSlots.map(s => s.name).join(' → '), error: (err as Error).message }), true); }
      }
      if (t.araSlot && !this.araInstances.has(t.id)) {
        try { await this.setupAraForTrack(t, t.araSlot.pluginId, t.araSlot.archive); }
        catch (err) { toast(tr('toast.araRestoreFailed', { error: (err as Error).message }), true); }
      }
    }
    this.engine.rebuildTracks(); this.mixer.rebuild(); this.automation.draw();
  }

  /** Attach an ARA plugin to an audio track: upload sources, place regions, stream playback. */
  async setupAraForTrack(t: Track, pluginId: string, archive?: string) {
    if (!this.bridge.connected) { toast(tr('toast.bridgeDisconnected'), true); return; }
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
    this.araNodes.set(t.id, node);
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
    toast(tr('toast.araAttached', { plugin: t.araSlot.name, track: t.name }));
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
    await this.teardownAraForTrack(t.id);
    t.araSlot = null;
    this.engine.rebuildTracks();
    this.markDirty(); this.refresh();
  }

  // ------------------------------------------------ keyboard

  private onKey(e: KeyboardEvent) {
    if (isTextEntryTarget(e.target)) return;
    if (e.code === 'Space') { e.preventDefault(); this.togglePlay(); }
    else if (e.ctrlKey && e.key === 'z') { e.preventDefault(); this.undo(); }
    else if (e.ctrlKey && (e.key === 'y' || (e.shiftKey && e.key === 'Z'))) { e.preventDefault(); this.redo(); }
    else if (e.ctrlKey && e.key === 's') {
      e.preventDefault();
      void this.saveProject();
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
    else if (this.computerKeyboard.handleKeyDown(e)) e.preventDefault();
  }

  private onKeyUp(e: KeyboardEvent) {
    if (this.computerKeyboard.handleKeyUp(e.code)) e.preventDefault();
  }
}
