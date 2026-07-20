# CLAUDE.md — WaveDAW 開発ガイド

このファイルは Claude Code（および人間の開発者）向けのプロジェクト全体像・仕様・進捗・変更履歴のリファレンス。

## プロジェクト概要

GitHub Pages で動作する Web DAW ＋ Windows 用ローカル Bridge（Rust）。
Bridge 接続時は実在の VST3 / ARA2 プラグインをブラウザから使用できる。

- **公開 URL**: https://xenoah.github.io/wave-daw/
- **リポジトリ**: https://github.com/Xenoah/wave-daw （main への push で GitHub Actions が Pages へ自動デプロイ）
- **方針**: 見た目だけのモック・ダミー機能は禁止。全機能が実動作し、実機テストで検証されていること。

## リポジトリ構成

```
app/                    Web アプリ (TypeScript + Vite, ランタイム依存ゼロ)
  src/model.ts          データモデル・シリアライズ（時間単位は「拍」が基本）
  src/db.ts             IndexedDB 永続化 (projects + audio PCM を別ストアで保存)
  src/wav.ts            WAV エンコード/デコード (16bit PCM / float32)
  src/audio/engine.ts   リアルタイムエンジン（トランスポート、ルックアヘッドスケジューラ、
                        ループ、オートメーション、録音、メトロノーム）
  src/audio/synth.ts    内蔵ポリシンセ（ノート＝ノードクラスタ方式。online/offline 両対応）
  src/audio/fx.ts       FX チェーン (EQ3→Comp→Delay→Reverb) 構築・パラメータ適用・IR 生成
  src/audio/render.ts   OfflineAudioContext での WAV/ステム書き出し（Bridge トラックは事前ベイク）
  src/bridge/client.ts  Bridge WebSocket クライアント（RPC + バイナリ音声 + ジッタバッファノード）
  src/worklets/io-worklet.js  AudioWorklet: recorder / bridge-io（リングバッファ）
  src/ui/app.ts         アプリシェル（状態、ツールバー、保存/書き出し、Bridge 統合、undo）
  src/ui/timeline.ts    アレンジビュー（Canvas。波形、クリップ編集、ループ、D&D、シーク）
  src/ui/pianoroll.ts   ピアノロール（Canvas。ノート編集、ベロシティ、時間ルーラー）
  src/ui/mixer.ts       ミキサー（ストリップ、メーター、FX/シンセエディタ、VST/ARA スロット）
  src/ui/automation.ts  オートメーションエディタ
  src/ui/widgets.ts     ノブ・モーダル・コンテキストメニュー・トースト等
  scripts/gen-icons.mjs PWA アイコン PNG 生成（zlib 直書き、依存なし）
  scripts/ui-smoke.mjs  Playwright ブラウザスモークテスト
  vite.config.ts        swPlugin: ビルド後に dist を走査して sw.js（プリキャッシュ）を生成
bridge/                 Windows ネイティブ Bridge (Rust)
  src/main.rs           WS サーバ (127.0.0.1:17890)、エンジンスレッド、プロトコルディスパッチ
  src/vst3.rs           VST3 COM ABI 宣言（IID・vtable を公式ヘッダから転写）
  src/hostobj.rs        ホスト実装 COM オブジェクト（IHostApplication/IBStream/IEventList/
                        IComponentHandler/IMessage/IAttributeList/IPlugFrame/IParameterChanges）
  src/host.rs           VST3 ホスト（スキャン、インスタンス、process、エディタウィンドウ）
  src/ara.rs            ARA2 ホスト（C ABI 転写、ホストコントローラ実装、AraDoc 管理）
  tests/real_plugins.rs 実プラグイン統合テスト（プラグイン不在ならスキップ）
  tests/melodyne_debug.rs Melodyne 段階別デバッグテスト（eprintln で即時フラッシュ）
docs/BRIDGE_PROTOCOL.md WS プロトコル仕様
docs/screenshot.png     UI スクリーンショット
.github/workflows/pages.yml  Pages デプロイ（app のテスト→ビルド→deploy-pages）
```

## Web アプリ仕様

### データモデル (`model.ts`)
- 位置・長さは基本「拍 (beat)」。オーディオクリップの offset/duration/フェードは「秒」。
- `Project { bpm, timeSig, loop, snap, masterGain, masterFx, tracks[], audioFiles[] }`
- `Track { kind: 'audio'|'midi', gain, pan, mute/solo/armed/monitor, clips[], fx, synth,
  automation[], bridgeSlots[], araSlot }`。v2 の `bridgeSlot` は読込み時に v3 の配列へ自動移行。
- MIDI ノートはクリップ相対拍。`start < 0 || start >= clip.length` のノートは再生・書き出しから除外（トリムの意味を成立させるため。engine.ts / render.ts の両方にガードあり）。
- `deserializeProject` は欠損フィールドにデフォルトを補完（前方互換）。

### エンジン (`engine.ts`)
- ルックアヘッド 150ms / tick 40ms のスケジューラ。ループは窓を loopEnd で分割し wrap。
- ループ端でオーディオクリップは `stop(loopEnd)`、wrap 後に `scheduleOverlapping` で途中再生。
- オートメーションは窓ごとに 8 分割の linearRamp で AudioParam に適用。`synth.cutoff` のみノート単位（発音時の値渡し）。
- 録音: getUserMedia → recorder ワークレット → Float32 チャンク蓄積 → 停止時に連結。モニタは armed トラックの `monitor` フラグで clipBus へ。
- Bridge トラック: `createBridgeNode` コールバックで BridgeTrackNode（ワークレット）を clipBus 直後に挿入。MIDI は `sendBridgeNote` 経由。

### 書き出し (`render.ts`)
- OfflineAudioContext でグラフ再構築。ステムはトラックごとにソロレンダー。
- Bridge プラグインは先に「ベイク」: FX→ドライミックスを全長レンダーして Bridge へ流す、
  インストゥルメント→ノートイベント列を送って全長分レンダー。fresh インスタンス + 現在の状態
  (getState) を適用してから実行。

### Bridge クライアント (`bridge/client.ts`)
- 自動再接続（5 秒間隔）。接続時にプロジェクトの bridgeSlots/araSlot を復元。
- VSTレーンは `vst:<stable slot id>:<u32 parameter id>`。値はVST3 normalized 0..1で、リアルタイムとオフライン書き出しの両方へサンプルオフセット付きで送信。
- リアルタイム: ワークレット 128 サンプル → 512 に集約して送信。ジッタバッファ 4096 フレーム
  （約 93ms @44.1k）。MIDI はストリームのサンプルクロックに対しサンプル精度で添付。
- ARA トラック: Web 側クリップ再生をミュートし（clipBus.gain=0）、トランスポート位置
  （songPosFrames、レイテンシ分先読み）を毎チャンク送信 → プラグインがリージョンをレンダー。

### UI 操作仕様
- タイムライン: クリップドラッグ移動（同種トラック間可）/端ドラッグでトリム/上部の白丸で
  フェード/Alt+クリックで分割/右クリックメニュー（分割・複製・削除・クリップゲイン）。
  ルーラー: クリック=シーク、Shift+ドラッグ=ループ範囲設定、空きレーンクリック=シーク。
  Ctrl+ホイール=ズーム、Shift+ホイール=横スクロール。ダブルクリック: MIDI レーン=クリップ作成
  →ピアノロール、オーディオレーン=インポート、ヘッダ=リネーム。
- ピアノロール: クリック=ノート追加（ドラッグで長さ）、右ドラッグ=消去、端ドラッグ=リサイズ、
  下部=ベロシティレーン、鍵盤クリック=試聴、上部ルーラー=シーク。
- キーボード: Space=再生/停止、Ctrl+Z/Y=undo/redo、Ctrl+S=保存（Bridge 状態も capture）、
  Del=削除、Home=先頭、←/→=スナップ単位シーク（Shift で小節単位）。選択中のシンセトラックは
  A S D F G H J K L ;（白鍵）/W E T Y U O P（黒鍵）で演奏、Z/Xでオクターブ変更。
  物理キー基準、同時押し対応。
- Undo はプロジェクト JSON スナップショット（最大 64）。音声 PCM は対象外。

### 永続化
- IndexedDB `wave-daw`: `projects`（JSON）、`audio`（`projectId/fileId` → チャンネル別 Blob）。
- 20 秒間隔の自動保存（dirty 時のみ）。
- `.wdaw` ファイル: `"WDAW1" + u32 jsonLen + json + {u32 idLen, id, u32 ch, u32 frames, f32...}*`

### PWA
- `vite.config.ts` の swPlugin が dist を走査し precache リスト入りの `sw.js` を生成。
- キャッシュ戦略: precache → cache-first、その他 GET は network-then-cache、失敗時 index フォールバック。localhost では SW 登録しない。

## Bridge 仕様 (Rust)

### 全体構造
- `main.rs`: TCP listener → 接続ごとに読み取りスレッド。全リクエストは 1 応答（サーバプッシュなし）。
  プラグイン操作はすべて単一の「エンジンスレッド」へ mpsc で転送（COM/ARA はこのスレッドでのみ呼ぶ）。
  エンジンスレッドはアイドル時に Win32 メッセージポンプ + 100ms ごとに ARA `notifyModelUpdates`。
- プロトコル詳細は `docs/BRIDGE_PROTOCOL.md`（JSON RPC + バイナリ op1=legacy process、op2=response、op3=ARA PCM、op4=VST parameter付きprocess）。

### VST3 ホスト (`vst3.rs` / `hostobj.rs` / `host.rs`)
- SDK 非依存。IID は `steinbergmedia/vst3_pluginterfaces` の `DECLARE_CLASS_IID` から転写し、
  `uid()` const fn が COM_COMPATIBLE (Windows) のバイト順を再現。
- インスタンス化フロー: LoadLibrary → `GetPluginFactory` → createInstance(IComponent) →
  initialize(IHostApplication) → コントローラ取得（同一オブジェクト QI or 別クラス）→
  setComponentHandler → IConnectionPoint 相互接続 → IAudioProcessor →
  setBusArrangements(stereo) → バス情報に基づきバッファ確保 → activateBus → setupProcessing
  → setActive → setProcessing → getState でコントローラ同期。
- ARA 用に `new_with_options(..., activate=false)` あり（バインドは setActive より前が必須）。
- process: 全バス分の AudioBusBuffers を用意（メイン以外は無音）。ProcessContext に
  playing/tempo/timeSig/projectTimeSamples を設定。MIDI は IEventList ホスト実装で渡す。
- 状態: `[u32 compLen][component state][u32 ctlLen][controller state]` コンテナ。
  復元は component.setState + controller.setComponentState + controller.setState。
- エディタ: `createView("editor")` → HWND 対応確認 → 独自ウィンドウ作成 → attached。
  IPlugFrame.resizeView でウィンドウ追従。WM_CLOSE は隠すだけ（破棄は destroy 時）。
- モジュールはスキャン後もアンロードしない（再ロードがクラッシュするプラグイン対策で意図的リーク）。

### ARA2 ホスト (`ara.rs`)
- Celemony `ARA_API` (Apache-2.0) の C API を Rust に転写。**全 ARA 構造体は
  `#[repr(C, packed)]` 必須**（後述の落とし穴 #1）。
- フロー: ARA Main Factory Class → IMainFactory::getFactory → `ara_initialize`
  （factory ポインタごとに参照カウントし initialize/uninitialize を厳密に対にする）→
  createDocumentControllerWithDocument（ホスト側 5 コントローラの struct を渡す。
  ContentAccess は null=未実装で正当）→ MusicalContext / RegionSequence 作成 →
  `IPlugInEntryPoint2::bindToDocumentControllerWithRoles`（全ロール）→ activate。
- 音声参照: createAudioSource + enableAudioSourceSamplesAccess → プラグインがホストの
  AudioReader コールバック（`aa_read_samples`）で PCM を読む。診断用に
  `READER_CREATES` / `READ_CALLS` カウンタあり。
- 再生: PlaybackRegion を作成し extension の playbackRendererInterface に addPlaybackRegion。
  通常の VST3 process（ProcessContext の位置情報）でリージェンが鳴る。
- 永続化: storeObjectsToArchive / restoreObjectsFromArchive。アーカイブコンテナは
  `[u32 idLen][documentArchiveID][data]`（restore 時に getDocumentArchiveID で返す）。
  復元前に同一 persistentID のソースを再作成しておくこと（Web 側は fileId を persistentID に使用）。
- 解析: requestAudioSourceContentAnalysis(kARAContentTypeNotes=10) →
  isAudioSourceContentAnalysisIncomplete をポーリング → ContentReader で ARAContentNote 読取。
- ライセンス: `is_licensed()` が `isLicensedForCapabilities`（interface structSize が
  `DCI_SIZE_THROUGH_IS_LICENSED` 以上の場合のみ呼ぶ）で判定。araCreate 応答の `licensed` に反映。
- 破棄: `destroy_ara_doc()` を必ず使う（リージョン→ソース→シーケンス/コンテキスト→
  **プラグインインスタンス→ドキュメントコントローラ→uninitializeARA** の順序が重要）。

### ABI の落とし穴（実際に踏んだもの・再発防止）
1. **ARA は x86/x64 で `#pragma pack(push, 1)`**（ARAInterface.h:96-106）。Rust 側は
   `#[repr(C, packed)]` にしないと i32 の後にポインタ/f64 が続く構造体
   （ARARegionSequenceProperties, ARAPlaybackRegionProperties, ARAInterfaceConfiguration,
   ARAContentNote 等）でオフセットがズレて **createRegionSequence でアクセス違反**する。
   packed フィールドは参照が取れないので、読むときはローカルへコピー
   （ARAContentNote は `ptr::read_unaligned`）。
2. **VST3 の `Event` 共用体は align 8**（DataEvent 等がポインタを含むため union が 8 バイト境界、
   union オフセットは 20 ではなく 24）。Rust 側は union に `[u64; 5]` メンバを入れて再現。
   ズレていると Vital が無音になる（クラッシュせず気づきにくい）。
3. `uninitializeARA` を呼ばずにプロセス終了すると Melodyne が終了時クラッシュ（0xc0000005）。
4. Rust の stdout はパイプ時ブロックバッファリングされるため、クラッシュ調査の print は
   `eprintln!`（stderr、即時フラッシュ）を使う。
5. Chrome の Local Network Access: https ページから `ws://127.0.0.1` へは許可プロンプトが出る
   （ユーザーが「許可」を選ぶ必要あり）。headless では自動拒否されるため、スモークテストは
   `--disable-features=LocalNetworkAccessChecks` を付けて起動。

## テスト

```powershell
# Web ユニット (28 tests: model/自動化補間/WAV codec/ピアノロール/i18n/theme/Bridge packet)
cd app; npx vitest run

# ブラウザスモーク（vite preview or 本番 URL に対して。Bridge 起動中なら接続確認も含む）
cd app; npx vite build; npx vite preview --port 4173   # 別プロセス
node scripts/ui-smoke.mjs http://localhost:4173/

# Bridge 実プラグイン統合テスト（要: 実プラグイン。不在ならスキップして green）
cd bridge; cargo test --test real_plugins -- --nocapture --test-threads=1
cd bridge; cargo test --test melodyne_debug -- --nocapture   # 段階別デバッグ
```

### 実機検証済み事項（2026-07-18、開発機）
- スキャン: Vital(Inst) / TH3(FX) / Melodyne(FX+ARA) を検出・分類
- Vital: ノートオンで発音（RMS energy 5.6）、ノートオフで減衰、状態 174KB 往復
- TH3: サイン波入力に対し歪み処理された出力
- Melodyne ARA: バインド→ソース登録（AudioReader 経由で全 48000 サンプル読取を確認）→
  リージョン配置→アーカイブ 20KB 保存/復元→クリーン teardown
- WS プロトコル: Node クライアントで全経路 E2E（`hello`〜`araNotes`〜destroy）
- ブラウザ: 本番 Pages → ローカル Bridge 接続（Bridge ✓ 表示）、トラック追加、クリップ作成、
  ピアノロール、3 種のシーク、再生、Ctrl+S 保存 — Playwright で確認
- 既知の制約: この開発機の Melodyne は未アクティベートのため解析結果が空・ARA レンダーが無音
  （Melodyne 仕様。`licensed:false` を検出して返す）。アクティベート済み環境で解析/編集レンダーが有効。

## 進捗ステータス

| 項目 | 状態 |
|---|---|
| タイムライン/クリップ編集/フェード/分割 | ✅ 完了 |
| 録音・読込み・書き出し (WAV/ステム) | ✅ 完了 |
| ピアノロール + 内蔵シンセ | ✅ 完了 |
| ミキサー + EQ/Comp/Delay/Reverb | ✅ 完了 |
| オートメーション | ✅ 完了（内蔵9パラメータ + VST3公開パラメータ） |
| 日本語/英語・dark/light/system・アプリ内ヘルプ | ✅ 完了 |
| 保存/読込み (IndexedDB + .wdaw) | ✅ 完了 |
| PWA/オフライン | ✅ 完了 |
| Pages 自動デプロイ | ✅ 稼働中 |
| Bridge: VST3 ホスト/UI/状態 | ✅ 完了・実機検証済み |
| Bridge: 複数プラグイン直列チェーン/バイパス/並べ替え | ✅ 完了・Vital→TH3 E2E済み |
| Bridge: VST3パラメータ列挙/サンプル精度オートメーション | ✅ 完了・リアルタイム/書き出し統合済み |
| Bridge: ARA2 参照/編集再生/保存復元 | ✅ 完了（解析はライセンス依存） |
| Web⇔Bridge 統合 (挿入/ベイク/復元) | ✅ 完了 |

### 今後の改善候補（未着手）
- タイムラインの再生追従スクロールの改善（現在は端到達時ジャンプ）
- ARA: 編集レンダーのオフライン書き出し統合のライセンス環境での検証
- bridge.exe のリリースバイナリ配布（GitHub Releases）

## 変更履歴（コミット単位）

- `023b53a` Initial commit（.gitattributes のみ）
- `e72ba9e` **Web アプリ一式**: モデル/エンジン/シンセ/FX/録音/レンダラ/タイムライン/ピアノロール/
  ミキサー/オートメーション/DB/.wdaw/PWA(sw 生成プラグイン+アイコン生成)/vitest 12 件/
  Pages ワークフロー。この push で Pages 有効化（build_type=workflow）。
- `6d9a6fd` **Rust Bridge 一式**: VST3 COM ホスト + ARA2 ホスト + WS サーバ + 実プラグイン統合テスト
  + Melodyne 段階テスト + docs/BRIDGE_PROTOCOL.md + README + スクリーンショット。
  開発中に修正した ABI 問題: Event union アライメント（Vital 無音→修正）、
  ARA pack(1)（createRegionSequence クラッシュ→全構造体 packed 化）、
  uninitializeARA 参照カウント（終了時クラッシュ→修正）。
  Web 側: araPlaceRegion の単位をフレーム→秒に統一。
- `a067cf6` Chrome Local Network Access 対応: スモークにフラグ追加、アプリ内 Bridge モーダルと
  README に許可手順を記載。
- `087845b` **シーク機能追加**: ピアノロール時間ルーラー（クリック/ドラッグ）、タイムライン空き
  エリアクリック、←/→ キー（Shift で小節単位）。スモークテストにシーク検証 3 種を追加。

## 開発時の注意

- `app/` は TypeScript strict。`npm run build` は `tsc --noEmit && vite build`。
- ランタイム依存を追加しない方針（現状 dependencies ゼロ、devDependencies のみ）。
- Bridge の COM/ARA 呼び出しはエンジンスレッド以外から行わない。
- ARA/VST3 の構造体を追加・変更するときは必ず公式ヘッダ
  （steinbergmedia/vst3_pluginterfaces, Celemony/ARA_API）と突き合わせる。
  ARA はメンバ順・pack(1)・structSize セマンティクス（実装済み最終フィールドまでのサイズ）に注意。
- Melodyne の DocumentControllerInterface structSize は 424（= isLicensedForCapabilities まで）。
  それ以降のメンバは structSize を確認してから呼ぶこと。
