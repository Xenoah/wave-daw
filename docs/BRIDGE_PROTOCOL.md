# WaveDAW Bridge Protocol

WebSocket server: `ws://127.0.0.1:17890` (localhost only). Text frames carry
JSON-RPC-style control messages; binary frames carry audio.

## JSON control messages

Request: `{ "id": n, "method": "...", "params": { ... } }`
Response: `{ "id": n, "result": ... }` or `{ "id": n, "error": "message" }`

| method | params | result |
|---|---|---|
| `hello` | — | `{name, version}` |
| `listPlugins` | `{rescan?}` | `[{id, path, name, vendor, category, isInstrument, hasAra}]` |
| `createInstance` | `{pluginId, sampleRate}` | `{instance, latency, hasEditor, licensed:null}` |
| `araCreate` | `{pluginId, sampleRate}` | `{instance, latency, hasEditor, licensed:bool\|null}` |
| `destroyInstance` | `{instance}` | `{}` |
| `openEditor` / `closeEditor` | `{instance}` | `{}` |
| `getState` | `{instance}` | `{state: base64}` — container `[u32 compLen][comp][u32 ctlLen][ctl]` |
| `setState` | `{instance, state}` | `{}` |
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

- Every JSON request gets exactly one response; op-1 frames get one op-2 frame.
- Instruments receive MIDI in the op-1 frame; FX receive the input audio; ARA
  instances render their playback regions according to `songPosFrames`
  (input audio is ignored). The web client mutes web-side clip playback for
  ARA tracks and streams transport position instead.
- Plugin processing runs on a single engine thread that also pumps Win32
  messages for native editor windows and delivers ARA model updates.
