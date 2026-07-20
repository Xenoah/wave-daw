# WaveDAW

GitHub Pages 上で動作するマルチトラック Web DAW。Windows 用ローカル Bridge を起動すると、実在の **VST3 / ARA2 プラグイン**（Vital、TH3、Melodyne 等）をブラウザから使用できます。

**▶ 起動: https://xenoah.github.io/wave-daw/**

![screenshot](docs/screenshot.png)

## 機能

### Web 単体（Bridge 不要）
- マルチトラックタイムライン（オーディオ / シンセトラック、波形表示、スナップ、ループ再生、メトロノーム）
- オーディオ: 読込み（WAV/MP3/OGG/FLAC、D&D対応）、**マイク録音**、分割（Alt+クリック）、移動、トリム、フェードイン/アウト、クリップゲイン
- MIDI ピアノロール（描画/移動/リサイズ/右ドラッグ消去、矩形複数選択、一括編集、Ctrl+C/V、ベロシティレーン、キー試聴）と内蔵ポリシンセ（2OSC+Sub、フィルタ+エンベロープ）。PCキーボードの `A S D F G H J K L ;`（白鍵）/ `W E T Y U O P`（黒鍵）で演奏でき、`Z`/`X` でオクターブを変更可能
- ミキサー: トラック毎フェーダー/パン/ミュート/ソロ/メーター + **EQ(3band) / コンプ / ディレイ(テンポ同期) / リバーブ**、マスターにも同一チェーン
- オートメーション（音量/パン/EQ/ディレイ/リバーブ/シンセカットオフ/VST3公開パラメータ、ポイント編集、再生・書き出しに反映）
- プロジェクトの IndexedDB 保存/読込み（自動保存付き）+ `.wdaw` ファイルのエクスポート/インポート（PCM 同梱）
- **WAV 書き出し（マスター / トラック別ステム）** — OfflineAudioContext による正確なレンダリング
- PWA / オフライン対応（Service Worker によるプリキャッシュ）
- 日本語/英語の即時切替、ダーク/ライト/OS連動テーマ、基本操作・ショートカット・Bridge設定をまとめたアプリ内ヘルプ

### Windows Bridge 接続時（`wave-bridge.exe`）
- `C:\Program Files\Common Files\VST3` を実スキャンし、**VST3 インストゥルメント/エフェクトをトラックごとの直列チェーンへ複数挿入**（並べ替え/バイパス、サンプル精度 MIDI・パラメータ変更、ジッタバッファ付きストリーミング処理、WAV 書き出しにも反映）
- **プラグイン固有のネイティブ UI** をウィンドウ表示（IPlugView/HWND、リサイズ対応）
- プラグイン状態（component + controller）の保存・復元（プロジェクトに保存）
- **ARA2**: オーディオトラックに ARA プラグイン（Melodyne 等）をアタッチ → クリップ音声を ARA Audio Source として参照させ、タイムライン位置に Playback Region を同期、編集結果をリアルタイム再生。ドキュメントアーカイブの保存・復元、解析ノートの読み取りに対応
- Bridge なしでも通常の Web DAW としてフル動作（接続は自動リトライ）

## 使い方

1. https://xenoah.github.io/wave-daw/ を開く（Chrome/Edge 推奨）
2. シンセトラックを選び、PCキーボードの `A S D F G H J K L ;` / `W E T Y U O P` で演奏（`Z`/`X` でオクターブ変更）。空きレーンをダブルクリックするとピアノロールでノートを描けます
3. オーディオはファイルをタイムラインへドラッグ＆ドロップ、`●` ボタンで録音
4. `Export ▾` から WAV / ステム書き出し、`Ctrl+S` で保存

### Bridge の起動（VST3 / ARA2 を使う場合）

```powershell
cd bridge
cargo build --release
.\target\release\wave-bridge.exe
```

ブラウザ側が数秒以内に自動接続し、ツールバー右上が `Bridge ✓` になります。Chrome/Edge では初回に「ローカルネットワークへのアクセス」許可を求められるので「許可」を選択してください。ミキサーの `+VST` / `+ARA` ボタンからプラグインを挿入できます（Bridge は `127.0.0.1:17890` のみで待ち受け、外部からは接続できません）。

## 開発

```powershell
# Web アプリ
cd app
npm install
npm run dev      # 開発サーバ
npm test         # ユニットテスト (vitest)
npm run build    # 本番ビルド

# ブラウザスモークテスト（要: npx playwright install chromium）
node scripts/ui-smoke.mjs http://localhost:4173/

# Bridge WebSocket E2E（Bridge起動中、Vital/TH3がなければskip）
npm run test:bridge -- ws://127.0.0.1:17890

# Bridge
cd bridge
cargo test --test real_plugins -- --test-threads=1   # 実プラグイン統合テスト
```

テスト用に既存Bridgeと併用する場合は、PowerShellで `$env:WAVE_DAW_BRIDGE_PORT=17891; cargo run` のように待受ポートを変更できます。

`main` への push で GitHub Actions が自動的に Pages へデプロイします。

## 実機テスト結果（このリポジトリの CI/開発機）

| テスト | 対象 | 結果 |
|---|---|---|
| VST3 スキャン | Vital / TH3 / Melodyne | 検出・分類（Inst/FX/ARA）OK |
| インストゥルメント発音 | Vital | ノートオンで発音、リリースで減衰 |
| エフェクト処理 | TH3 | 実信号の歪み処理を確認 |
| 状態保存 | Vital | 174KB の状態を往復 |
| VST3直列チェーン | Vital → TH3 | WebSocket E2Eで2段処理・音声出力を確認 |
| VST3パラメータ | Vital | 2852パラメータ列挙、サンプルオフセット付き変更を確認 |
| ARA2 バインド | Melodyne | ARAFactory 取得 → DocumentController → IPlugInEntryPoint2 バインド |
| ARA2 音声参照 | Melodyne | ホスト AudioReader 経由で全サンプル読取を確認 |
| ARA2 アーカイブ | Melodyne | 20KB のドキュメント保存・復元 |
| WS プロトコル | 全経路 | ブラウザ相当クライアントで E2E 成功 |

注: Melodyne の解析・編集レンダリングにはライセンス（アクティベーション）が必要です。未ライセンス時は Melodyne 仕様により解析結果が空・レンダーが無音になります（Bridge はライセンス状態を `isLicensedForCapabilities` で検出して通知します）。

## アーキテクチャ

- `app/` — TypeScript + Vite。ランタイム依存ゼロ。Web Audio graph（トラック毎 EQ→Comp→Delay→Reverb→Gain→Pan）、ルックアヘッドスケジューラ、Canvas UI
- `bridge/` — Rust。VST3 は COM ABI を直接実装（公式 `vst3_pluginterfaces` から転写した IID/vtable）、ARA2 は Celemony 公式 C API（`ARA_API`、pack(1) ABI）を転写。WebSocket（JSON 制御 + バイナリ音声フレーム）
- 詳細: [docs/BRIDGE_PROTOCOL.md](docs/BRIDGE_PROTOCOL.md)

## ライセンス注記

- VST® は Steinberg Media Technologies GmbH の商標です。Bridge は VST3 インターフェース定義（GPLv3 とのデュアルライセンス）に基づくホスト実装です
- ARA API 定義は Celemony Software GmbH（Apache-2.0）によるものです
