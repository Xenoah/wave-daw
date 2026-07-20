export type Language = 'ja' | 'en';

export const LANGUAGE_STORAGE_KEY = 'wave-daw.language';

const en = {
  'app.project': '☰ Project',
  'app.bpm': 'BPM',
  'app.snap': 'Snap {value}',
  'app.loop': 'Loop',
  'app.click': 'Click',
  'app.addSynth': '+ Synth Track',
  'app.addAudio': '+ Audio Track',
  'app.importAudio': 'Import Audio',
  'app.export': 'Export ▾',
  'app.bridge': 'Bridge',
  'app.bridgeConnected': 'Bridge ✓',
  'app.pianoRoll': 'Piano Roll',
  'app.mixer': 'Mixer',
  'app.automation': 'Automation',
  'app.ready': 'Ready',
  'app.shortHint': 'Space: play · A–;: piano keys · Z/X: octave · Ctrl+S: save · Del: delete',
  'settings.language': 'Language',
  'settings.theme': 'Theme',
  'settings.japanese': '日本語',
  'settings.english': 'English',
  'settings.dark': 'Dark',
  'settings.light': 'Light',
  'settings.system': 'System',
  'settings.help': 'Help',
  'project.new': 'New Project',
  'project.open': 'Open…',
  'project.save': 'Save (Ctrl+S)',
  'project.rename': 'Rename…',
  'project.exportFile': 'Export Project File (.wdaw)',
  'project.importFile': 'Import Project File…',
  'project.renameTitle': 'Rename Project',
  'project.openTitle': 'Open Project',
  'project.empty': 'No saved projects',
  'project.untitled': 'Untitled',
  'export.mix16': 'Mix WAV (16-bit)',
  'export.mix32': 'Mix WAV (32-bit float)',
  'export.stems16': 'Stems ZIP (16-bit)',
  'export.stems32': 'Stems ZIP (32-bit float)',
  'export.master': 'Export WAV (Master)',
  'export.stems': 'Export Stems (per track)',
  'common.ok': 'OK',
  'common.reconnect': 'Reconnect',
  'common.rescan': 'Rescan',
  'status.saved': 'Saved {time}',
  'status.recording': 'Recording…',
  'status.rendering': 'Rendering…',
  'status.exportDone': 'Export complete',
  'status.exportFailed': 'Export failed',
  'status.keyboardOctave': 'Computer keyboard octave: C{octave}',
  'toast.noRecording': 'No recorded audio is available',
  'toast.recordingPlaced': 'Recording placed on {name}',
  'toast.noAudioTrack': 'There is no audio track',
  'toast.micFailed': 'Could not access the microphone: {error}',
  'toast.importComplete': 'Imported: {name}',
  'toast.importFailed': 'Import failed: {error}',
  'toast.saved': 'Saved: {name}',
  'toast.saveFailed': 'Save failed: {error}',
  'toast.projectMissing': 'Project not found',
  'toast.projectOpened': 'Project: {name}',
  'toast.exportingStems': 'Exporting stems…',
  'toast.exportingWav': 'Exporting WAV…',
  'toast.exportComplete': 'Export complete',
  'toast.exportFailed': 'Export failed: {error}',
  'toast.bridgeConnected': 'Connected to Bridge — VST3/ARA is available',
  'toast.bridgeDisconnected': 'Bridge is not connected',
  'toast.rescanned': 'Rescan complete',
  'toast.pluginInserted': 'Inserted {plugin} on {track}',
  'toast.pluginInsertFailed': 'Could not insert plug-in: {error}',
  'toast.pluginRestoreFailed': 'Could not restore {plugin}: {error}',
  'toast.araRestoreFailed': 'ARA restore failed: {error}',
  'toast.araAttached': 'ARA: {plugin} is referencing {track}',
  'bridge.title': 'WaveDAW Bridge',
  'bridge.pluginsTitle': 'Bridge Plugins',
  'bridge.instructions': 'To use native VST3 / ARA2 plug-ins, start WaveDAW Bridge for Windows.',
  'bridge.runInstructions': 'Run cargo run --release in the bridge/ directory, or start wave-bridge.exe. Endpoint: ws://127.0.0.1:17890',
  'bridge.localNetwork': 'The browser may ask for Local Network Access. Allow it so WaveDAW can connect to the Bridge running on this computer.',
  'bridge.status': 'Status: {status}',
  'bridge.connected': 'connected',
  'bridge.disconnected': 'disconnected',
  'toast.instrumentFirst': 'An instrument can only be inserted at the start of a chain',
  'mixer.selectVst': 'Select a VST3 plug-in',
  'mixer.noPlugins': 'No plug-ins found',
  'mixer.instanceMissing': 'The plug-in instance is unavailable',
  'mixer.chainTitle': 'VST3 Chain — {track}',
  'mixer.bypass': 'Bypass',
  'mixer.enable': 'Enable',
  'mixer.addEffect': '+ Effect',
  'mixer.saveAllStates': 'Save all plug-in states',
  'mixer.chainStateSaved': 'Plug-in chain state saved',
  'ara.select': 'Select an ARA plug-in',
  'ara.notFound': 'No ARA-compatible plug-ins found',
  'ara.openEditor': 'Open editor UI',
  'ara.instanceMissing': 'The ARA instance is unavailable',
  'ara.saveArchive': 'Save document (Archive)',
  'ara.archiveSaved': 'ARA archive saved ({size} KB)',
  'ara.resync': 'Resync regions',
  'ara.synced': 'Regions synchronized',
  'ara.showNotes': 'Show detected notes',
  'ara.noAudioClip': 'There is no audio clip',
  'ara.noteCount': 'Detected notes: {count}',
  'ara.detach': 'Detach ARA',
  'automation.parameter': 'Parameter:',
  'automation.toggleLane': 'Enable / disable lane',
  'automation.clear': 'Clear',
  'automation.selectTrack': 'Select a track',
  'automation.hint': 'Click to add a point / right-click to delete — {track} · {parameter}',
  'piano.openClip': 'Double-click a MIDI clip to open it (double-click an empty synth track to create one)',
  'help.title': 'WaveDAW Help',
  'help.introTitle': 'Getting started',
  'help.intro': 'Add a synth or audio track from the toolbar. Double-click a MIDI clip to edit notes in Piano Roll. Use Mixer for levels and effects, and Automation for changes over time.',
  'help.shortcutsTitle': 'Keyboard shortcuts',
  'help.shortcut.play': 'Space — Play / pause',
  'help.shortcut.save': 'Ctrl+S — Save the project',
  'help.shortcut.undo': 'Ctrl+Z / Ctrl+Y — Undo / redo',
  'help.shortcut.delete': 'Delete / Backspace — Delete selected clips or notes',
  'help.shortcut.home': 'Home — Move the playhead to the start',
  'help.shortcut.move': '← / → — Move the playhead; hold Shift to move by one bar',
  'help.shortcut.notes': 'Ctrl+C / Ctrl+V — Copy / paste selected Piano Roll notes',
  'help.shortcut.keyboard': 'A S D F G H J K L ; / W E T Y U O P — Play the selected synth · Z / X — Octave down / up',
  'help.bridgeTitle': 'Bridge and Local Network Access',
  'help.bridge': 'WaveDAW Bridge connects this web app to native Windows VST3 and ARA2 plug-ins. Start the Bridge first, then allow Local Network Access if the browser asks. The connection stays on your computer at localhost.',
  'help.vstChain': 'A track can host a serial VST3 chain. Open its VST button in Mixer to reorder, bypass, remove, or open each plug-in. Exposed automatable parameters appear in Automation.',
  'help.lnaTrouble': 'If it does not connect, check the browser site permission for Local Network Access, confirm the Bridge is running, then use Bridge → Reconnect.',
  'help.limitsTitle': 'VST / ARA limitations',
  'help.limit.chain': 'Only installed VST3 plug-ins found by the Windows Bridge scan are available; unsupported plug-ins may fail to load or open an editor.',
  'help.limit.automation': 'VST parameter automation requires a plug-in that exposes automatable parameters through Bridge.',
  'help.limit.ara': 'ARA2 behavior depends on the plug-in. Melodyne requires an activated installation for complete testing.',
  'help.limit.browser': 'Native plug-in windows are opened by Bridge and may appear separately from the browser.',
  'help.close': 'Close help',
} as const;

export type TranslationKey = keyof typeof en;

const ja: Record<TranslationKey, string> = {
  'app.project': '☰ プロジェクト',
  'app.bpm': 'BPM',
  'app.snap': 'スナップ {value}',
  'app.loop': 'ループ',
  'app.click': 'クリック',
  'app.addSynth': '+ シンセトラック',
  'app.addAudio': '+ オーディオトラック',
  'app.importAudio': 'オーディオ読込',
  'app.export': '書き出し ▾',
  'app.bridge': 'Bridge',
  'app.bridgeConnected': 'Bridge ✓',
  'app.pianoRoll': 'ピアノロール',
  'app.mixer': 'ミキサー',
  'app.automation': 'オートメーション',
  'app.ready': '準備完了',
  'app.shortHint': 'Space: 再生 · A〜;: 鍵盤 · Z/X: オクターブ · Ctrl+S: 保存 · Del: 削除',
  'settings.language': '言語',
  'settings.theme': 'テーマ',
  'settings.japanese': '日本語',
  'settings.english': 'English',
  'settings.dark': 'ダーク',
  'settings.light': 'ライト',
  'settings.system': 'システム',
  'settings.help': 'ヘルプ',
  'project.new': '新規プロジェクト',
  'project.open': '開く…',
  'project.save': '保存 (Ctrl+S)',
  'project.rename': '名前を変更…',
  'project.exportFile': 'プロジェクトファイルを書き出す (.wdaw)',
  'project.importFile': 'プロジェクトファイルを読み込む…',
  'project.renameTitle': 'プロジェクト名を変更',
  'project.openTitle': 'プロジェクトを開く',
  'project.empty': '保存済みのプロジェクトはありません',
  'project.untitled': '無題',
  'export.mix16': 'ミックス WAV (16-bit)',
  'export.mix32': 'ミックス WAV (32-bit float)',
  'export.stems16': 'ステム ZIP (16-bit)',
  'export.stems32': 'ステム ZIP (32-bit float)',
  'export.master': 'WAVを書き出す (マスター)',
  'export.stems': 'ステムを書き出す (トラック別)',
  'common.ok': 'OK',
  'common.reconnect': '再接続',
  'common.rescan': '再スキャン',
  'status.saved': '保存済み {time}',
  'status.recording': '録音中…',
  'status.rendering': 'レンダリング中…',
  'status.exportDone': '書き出し完了',
  'status.exportFailed': '書き出し失敗',
  'status.keyboardOctave': 'PCキーボードのオクターブ: C{octave}',
  'toast.noRecording': '録音データがありません',
  'toast.recordingPlaced': '{name} に録音を配置しました',
  'toast.noAudioTrack': 'オーディオトラックがありません',
  'toast.micFailed': 'マイクにアクセスできません: {error}',
  'toast.importComplete': '読み込み完了: {name}',
  'toast.importFailed': '読み込み失敗: {error}',
  'toast.saved': '保存しました: {name}',
  'toast.saveFailed': '保存失敗: {error}',
  'toast.projectMissing': 'プロジェクトが見つかりません',
  'toast.projectOpened': 'プロジェクト: {name}',
  'toast.exportingStems': 'ステムを書き出し中…',
  'toast.exportingWav': 'WAVを書き出し中…',
  'toast.exportComplete': '書き出し完了',
  'toast.exportFailed': '書き出し失敗: {error}',
  'toast.bridgeConnected': 'Bridge に接続しました — VST3/ARA が使用可能です',
  'toast.bridgeDisconnected': 'Bridge 未接続です',
  'toast.rescanned': '再スキャンしました',
  'toast.pluginInserted': '{plugin} を {track} に挿入しました',
  'toast.pluginInsertFailed': 'プラグイン挿入失敗: {error}',
  'toast.pluginRestoreFailed': '{plugin} を復元できません: {error}',
  'toast.araRestoreFailed': 'ARA 復元失敗: {error}',
  'toast.araAttached': 'ARA: {plugin} が {track} を参照しています',
  'bridge.title': 'WaveDAW Bridge',
  'bridge.pluginsTitle': 'Bridge プラグイン',
  'bridge.instructions': 'ネイティブ VST3 / ARA2 プラグインを使うには、Windows 用 WaveDAW Bridge を起動してください。',
  'bridge.runInstructions': 'bridge/ ディレクトリで cargo run --release を実行するか、wave-bridge.exe を起動します。接続先: ws://127.0.0.1:17890',
  'bridge.localNetwork': 'ブラウザがローカルネットワークへのアクセスを求めた場合は、このPCで動作するBridgeへ接続できるよう許可してください。',
  'bridge.status': '状態: {status}',
  'bridge.connected': '接続済み',
  'bridge.disconnected': '未接続',
  'toast.instrumentFirst': 'Instrument はチェーンの先頭にのみ挿入できます',
  'mixer.selectVst': 'VST3 プラグインを選択',
  'mixer.noPlugins': 'プラグインが見つかりません',
  'mixer.instanceMissing': 'インスタンスがありません',
  'mixer.chainTitle': 'VST3 チェーン — {track}',
  'mixer.bypass': 'バイパス',
  'mixer.enable': '有効化',
  'mixer.addEffect': '+ エフェクト',
  'mixer.saveAllStates': 'すべての状態を保存',
  'mixer.chainStateSaved': 'プラグインチェーン状態を保存しました',
  'ara.select': 'ARA プラグインを選択',
  'ara.notFound': 'ARA 対応プラグインが見つかりません',
  'ara.openEditor': 'エディタUIを開く',
  'ara.instanceMissing': 'ARA インスタンスがありません',
  'ara.saveArchive': 'ドキュメントを保存 (Archive)',
  'ara.archiveSaved': 'ARA アーカイブを保存しました ({size} KB)',
  'ara.resync': 'リージョンを再同期',
  'ara.synced': '同期しました',
  'ara.showNotes': '解析ノートを表示',
  'ara.noAudioClip': 'オーディオクリップがありません',
  'ara.noteCount': '検出ノート数: {count}',
  'ara.detach': 'ARA を解除',
  'automation.parameter': 'パラメータ:',
  'automation.toggleLane': 'レーン有効/無効',
  'automation.clear': 'クリア',
  'automation.selectTrack': 'トラックを選択してください',
  'automation.hint': 'クリックでポイント追加 / 右クリックで削除 — {track} · {parameter}',
  'piano.openClip': 'MIDIクリップをダブルクリックして開いてください（シンセトラック上でダブルクリックで新規作成）',
  'help.title': 'WaveDAW ヘルプ',
  'help.introTitle': '基本操作',
  'help.intro': 'ツールバーからシンセまたはオーディオトラックを追加します。MIDIクリップをダブルクリックするとピアノロールでノートを編集できます。音量とエフェクトはミキサー、時間変化はオートメーションで操作します。',
  'help.shortcutsTitle': 'キーボードショートカット',
  'help.shortcut.play': 'Space — 再生 / 一時停止',
  'help.shortcut.save': 'Ctrl+S — プロジェクトを保存',
  'help.shortcut.undo': 'Ctrl+Z / Ctrl+Y — 元に戻す / やり直す',
  'help.shortcut.delete': 'Delete / Backspace — 選択中のクリップまたはノートを削除',
  'help.shortcut.home': 'Home — 再生位置を先頭へ移動',
  'help.shortcut.move': '← / → — 再生位置を移動、Shiftを押すと1小節単位',
  'help.shortcut.notes': 'Ctrl+C / Ctrl+V — ピアノロールで選択したノートをコピー / 貼り付け',
  'help.shortcut.keyboard': 'A S D F G H J K L ; / W E T Y U O P — 選択中のシンセを演奏 · Z / X — オクターブ上下',
  'help.bridgeTitle': 'Bridge とローカルネットワークアクセス',
  'help.bridge': 'WaveDAW Bridgeは、このWebアプリとWindowsのネイティブVST3/ARA2プラグインを接続します。先にBridgeを起動し、ブラウザに求められたらローカルネットワークアクセスを許可してください。通信先はこのPCのlocalhostです。',
  'help.vstChain': 'トラックにはVST3を直列チェーンで複数挿入できます。ミキサーのVSTボタンから並べ替え、バイパス、削除、各UI表示を操作でき、公開パラメータはオートメーションに表示されます。',
  'help.lnaTrouble': '接続できない場合は、ブラウザのサイト権限でローカルネットワークアクセスを確認し、Bridgeが起動中であることを確かめてから、Bridge → 再接続を実行してください。',
  'help.limitsTitle': 'VST / ARA の制約',
  'help.limit.chain': 'Windows Bridgeのスキャンで検出されたインストール済みVST3のみ使用できます。非対応プラグインは読み込みやエディタ表示に失敗する場合があります。',
  'help.limit.automation': 'VSTパラメータオートメーションには、Bridge経由でオートメーション可能なパラメータを公開するプラグインが必要です。',
  'help.limit.ara': 'ARA2の動作はプラグインに依存します。Melodyneの完全な検証にはアクティベート済み環境が必要です。',
  'help.limit.browser': 'ネイティブプラグイン画面はBridgeが開くため、ブラウザとは別のウィンドウに表示される場合があります。',
  'help.close': 'ヘルプを閉じる',
};

const dictionaries: Record<Language, Record<TranslationKey, string>> = { en, ja };
let language: Language = detectLanguage();

export function normalizeLanguage(value: string | null | undefined): Language | null {
  if (!value) return null;
  const base = value.trim().toLowerCase().split(/[-_]/)[0];
  return base === 'ja' || base === 'en' ? base : null;
}

export function chooseLanguage(stored: string | null | undefined, browserLanguages: readonly string[] = []): Language {
  const saved = normalizeLanguage(stored);
  if (saved) return saved;
  for (const candidate of browserLanguages) {
    const normalized = normalizeLanguage(candidate);
    if (normalized) return normalized;
  }
  return 'en';
}

function readStoredLanguage(): string | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage.getItem(LANGUAGE_STORAGE_KEY); }
  catch { return null; }
}

function browserLanguages(): readonly string[] {
  if (typeof navigator === 'undefined') return [];
  return navigator.languages?.length ? navigator.languages : [navigator.language];
}

function detectLanguage(): Language {
  return chooseLanguage(readStoredLanguage(), browserLanguages());
}

export function getLanguage(): Language { return language; }

export function t(key: TranslationKey, values: Record<string, string | number> = {}): string {
  const template = dictionaries[language][key] ?? dictionaries.en[key];
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : match);
}

export function localizeElement<T extends HTMLElement>(
  element: T,
  key: TranslationKey,
  values: Record<string, string | number> = {},
): T {
  element.dataset.i18n = key;
  if (Object.keys(values).length) element.dataset.i18nValues = JSON.stringify(values);
  element.textContent = t(key, values);
  return element;
}

export function applyTranslations(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((element) => {
    const key = element.dataset.i18n as TranslationKey | undefined;
    if (key && Object.prototype.hasOwnProperty.call(en, key)) {
      let values: Record<string, string | number> = {};
      try { values = element.dataset.i18nValues ? JSON.parse(element.dataset.i18nValues) : {}; } catch { /* ignore invalid metadata */ }
      element.textContent = t(key, values);
    }
  });
  if (typeof document !== 'undefined') document.documentElement.lang = language;
}

export function setLanguage(next: Language): void {
  if (next !== 'ja' && next !== 'en') return;
  const changed = language !== next;
  language = next;
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(LANGUAGE_STORAGE_KEY, next); } catch { /* storage is optional */ }
  if (typeof document !== 'undefined') applyTranslations(document);
  if (changed && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('wave-daw:language-change', { detail: { language: next } }));
  }
}

if (typeof document !== 'undefined') document.documentElement.lang = language;
