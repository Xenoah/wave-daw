# WaveDAW Bridge Protocol

WebSocket server: `ws://127.0.0.1:17890` (localhost only). Text frames carry
JSON-RPC-style control messages; binary frames carry audio.
For isolated tests, set `WAVE_DAW_BRIDGE_PORT` before starting the Bridge to use another localhost port.

## JSON control messages

Request: `{ "id": n, "method": "...", "params": { ... } }`
Response: `{ "id": n, "result": ... }` or `{ "id": n, "error": "message" }`

| method | params | result |
|---|---|---|
| `hello` | — | `{name, version, protocolVersion, capabilities}` |
| `listPlugins` | `{rescan?}` | `[{id, path, name, vendor, category, isInstrument, hasAra}]` |
| `createInstance` | `{pluginId, sampleRate}` | `{instance, latency, hasEditor, licensed:null}` |
| `createChain` | `{pluginIds, sampleRate}` | `{instance, latency, plugins:[{index, pluginId, latency, hasEditor, bypass}]}` |
| `chainAddPlugin` | `{instance, pluginId, index?}` | updated `{latency, plugins}` |
| `chainRemovePlugin` | `{instance, pluginIndex}` | updated `{latency, plugins}` |
| `chainMovePlugin` | `{instance, from, to}` | updated `{latency, plugins}` |
| `setPluginBypass` | `{instance, pluginIndex?, bypass}` | `{}` |
| `araCreate` | `{pluginId, sampleRate}` | `{instance, latency, hasEditor, licensed:bool\|null}` |
| `destroyInstance` | `{instance}` | `{}` |
| `openEditor` / `closeEditor` | `{instance, pluginIndex?}` | `{}` |
| `getParameters` | `{instance, pluginIndex?}` | `[{id, title, units, defaultNormalized, stepCount, flags}]` |
| `getState` | `{instance, pluginIndex?}` | `{state: base64}` — container `[u32 compLen][comp][u32 ctlLen][ctl]` |
| `setState` | `{instance, pluginIndex?, state}` | `{}` |
| `getChainState` | `{instance}` | `{states:[base64, ...]}` in chain order |
| `setChainState` | `{instance, states:[base64\|null, ...]}` | `{}`; empty/null keeps that plugin's current state |
| `araAddSource` | `{instance, sourceId, name, sampleRate, channels, frames}` | staging index (number) |
| `araCommitSource` | `{instance, sourceIdx}` | `{}` — creates ARA audio source + modification, requests analysis |
| `araPlaceRegion` | `{instance, sourceId, startSec, durationSec, offsetSec}` | region index |
| `araClearRegions` | `{instance}` | `{}` |
| `araArchive` | `{instance}` | `{archive: base64}` — container `[u32 idLen][archiveID][data]` |
| `araRestore` | `{instance, archive}` | `{}` (sources with matching persistentIDs must exist) |
| `araNotes` | `{instance, sourceId, waitMs?}` | `{notes: [{start, duration, pitch}]}` (waits for analysis) |

## Binary frames (little-endian)

### op 1 — process request (client → bridge)

```
u8  op = 1
u8  flags          bit0 = transport playing
u16 numMidi
u32 instance
u32 seq
u32 frames
f64 songPosFrames  (timeline position of this block, in samples)
numMidi × { u32 sampleOffset; u8 kind (1=on, 0=off); u8 pitch; u8 velocity; u8 pad }
f32 × frames       left input
f32 × frames       right input
```

### op 2 — process response (bridge → client)

```
u8 op = 2, u8×3 pad
u32 instance
u32 seq
u32 frames
f32 × frames left, f32 × frames right
```

### op 4 — process request with VST3 parameter changes (client → bridge)

Bytes 0–23 are identical to op 1. The parameter count is appended before the
MIDI records, so legacy op-1 parsing and framing remain unchanged.

```
u8  op = 4
u8  flags          bit0 = transport playing
u16 numMidi
u32 instance
u32 seq
u32 frames
f64 songPosFrames
u16 numParams      byte offset 24
u16 reserved       byte offset 26, write zero
numMidi × { u32 sampleOffset; u8 kind; u8 pitch; u8 velocity; u8 pad }
numParams × {
  u16 pluginIndex; u16 pad;
  u32 sampleOffset; u32 paramId; f64 normalizedValue
}
f32 × frames       left input
f32 × frames       right input
```

`normalizedValue` is clamped to `[0, 1]`, and `sampleOffset` is clamped to the
current block. Events are grouped by parameter ID into VST3
`IParameterChanges` / `IParamValueQueue` objects and sent to the selected
chain plugin. Use op 1 when a block has no automation; it remains fully
supported.

### op 3 — ARA source PCM upload chunk (client → bridge, no response)

```
u8 op = 3
u8 channel
u16 pad
u32 instance
u32 stagingIndex (from araAddSource)
u32 startFrame
f32 × n samples
```

## Semantics

- Every JSON request gets exactly one response; op-1 and op-4 frames get one op-2 frame.
- A `createInstance` result is represented internally as a one-plugin chain,
  so all legacy single-plugin calls retain their original behavior. A chain is
  processed in ascending `pluginIndex`; bypassed plugins pass audio through.
- Instruments receive MIDI in the process frame; FX receive the input audio; ARA
  instances render their playback regions according to `songPosFrames`
  (input audio is ignored). The web client mutes web-side clip playback for
  ARA tracks and streams transport position instead.
- Plugin processing runs on a single engine thread that also pumps Win32
  messages for native editor windows and delivers ARA model updates.
