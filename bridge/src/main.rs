// WaveDAW Bridge: local WebSocket server exposing native VST3/ARA2 hosting
// to the browser app. Binds 127.0.0.1 only.

mod ara;
mod host;
mod hostobj;
mod vst3;

use base64::Engine as _;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::TcpListener;
use std::path::Path;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::time::{Duration, Instant};

const PORT: u16 = 17890;

// ---------------------------------------------------------------- engine commands

enum Cmd {
    List { rescan: bool, reply: Sender<Vec<host::PluginInfo>> },
    Create { plugin_id: String, sample_rate: f64, ara: bool, reply: Sender<Result<(u32, u32, bool, Option<bool>), String>> },
    Destroy { instance: u32, reply: Sender<()> },
    Process {
        instance: u32,
        playing: bool,
        song_pos: f64,
        midi: Vec<(u32, u8, u8, u8)>,
        l: Vec<f32>,
        r: Vec<f32>,
        reply: Sender<Option<(Vec<f32>, Vec<f32>)>>,
    },
    OpenEditor { instance: u32, reply: Sender<Result<(), String>> },
    CloseEditor { instance: u32, reply: Sender<()> },
    GetState { instance: u32, reply: Sender<Result<Vec<u8>, String>> },
    SetState { instance: u32, data: Vec<u8>, reply: Sender<Result<(), String>> },
    AraAddSource { instance: u32, source_id: String, name: String, sample_rate: f64, channels: u32, frames: u32, reply: Sender<Result<u32, String>> },
    AraUpload { instance: u32, source_idx: u32, ch: u8, start: u32, data: Vec<f32> },
    AraCommit { instance: u32, source_idx: u32, reply: Sender<Result<(), String>> },
    AraPlaceRegion { instance: u32, source_id: String, start: f64, duration: f64, offset: f64, reply: Sender<Result<u32, String>> },
    AraClearRegions { instance: u32, reply: Sender<Result<(), String>> },
    AraArchive { instance: u32, reply: Sender<Result<Vec<u8>, String>> },
    AraRestore { instance: u32, data: Vec<u8>, reply: Sender<Result<(), String>> },
    AraNotes { instance: u32, source_id: String, wait_ms: u64, reply: Sender<Result<Vec<(f64, f64, i32)>, String>> },
}

struct Staging {
    source_id: String,
    name: String,
    sample_rate: f64,
    channels: Vec<Vec<f32>>,
}

enum Slot {
    Vst(host::PluginInstance),
    Ara { doc: ara::AraDoc, staging: HashMap<u32, Staging>, next_staging: u32 },
}

struct Engine {
    plugins: Vec<host::PluginInfo>,
    instances: HashMap<u32, Slot>,
    next_id: u32,
    last_tick: Instant,
}

impl Engine {
    fn find_plugin(&mut self, id: &str) -> Option<host::PluginInfo> {
        if self.plugins.is_empty() {
            self.plugins = host::scan_plugins();
        }
        self.plugins.iter().find(|p| p.id == id).cloned()
    }

    fn handle(&mut self, cmd: Cmd) {
        match cmd {
            Cmd::List { rescan, reply } => {
                if rescan || self.plugins.is_empty() {
                    self.plugins = host::scan_plugins();
                }
                let _ = reply.send(self.plugins.clone());
            }
            Cmd::Create { plugin_id, sample_rate, ara, reply } => {
                let res = (|| {
                    let info = self.find_plugin(&plugin_id).ok_or("unknown plugin id")?;
                    let id = self.next_id;
                    if ara {
                        if !info.has_ara { return Err("plugin has no ARA support".into()); }
                        let doc = unsafe { ara::AraDoc::new(Path::new(&info.path), &info.cid, sample_rate, 512)? };
                        let has_editor = !doc.instance.as_ref().unwrap().controller.is_null();
                        let latency = doc.instance.as_ref().unwrap().latency;
                        let licensed = unsafe { doc.is_licensed() };
                        self.instances.insert(id, Slot::Ara { doc, staging: HashMap::new(), next_staging: 0 });
                        self.next_id += 1;
                        Ok((id, latency, has_editor, licensed))
                    } else {
                        let inst = host::PluginInstance::new(Path::new(&info.path), &info.cid, sample_rate, 512)?;
                        let has_editor = !inst.controller.is_null();
                        let latency = inst.latency;
                        self.instances.insert(id, Slot::Vst(inst));
                        self.next_id += 1;
                        Ok((id, latency, has_editor, None))
                    }
                })();
                let _ = reply.send(res);
            }
            Cmd::Destroy { instance, reply } => {
                if let Some(slot) = self.instances.remove(&instance) {
                    match slot {
                        Slot::Vst(inst) => drop(inst),
                        Slot::Ara { doc, .. } => unsafe { ara::destroy_ara_doc(doc) },
                    }
                }
                let _ = reply.send(());
            }
            Cmd::Process { instance, playing, song_pos, midi, l, r, reply } => {
                let out = match self.instances.get_mut(&instance) {
                    Some(Slot::Vst(inst)) => Some(unsafe { inst.process(&l, &r, &midi, playing, song_pos) }),
                    Some(Slot::Ara { doc, .. }) => {
                        let inst = doc.instance.as_mut().unwrap();
                        Some(unsafe { inst.process(&l, &r, &midi, playing, song_pos) })
                    }
                    None => None,
                };
                let _ = reply.send(out);
            }
            Cmd::OpenEditor { instance, reply } => {
                let res = match self.instances.get_mut(&instance) {
                    Some(Slot::Vst(inst)) => unsafe { inst.open_editor("WaveDAW Bridge — Plugin") },
                    Some(Slot::Ara { doc, .. }) => unsafe { doc.instance.as_mut().unwrap().open_editor("WaveDAW Bridge — ARA Editor") },
                    None => Err("no such instance".into()),
                };
                let _ = reply.send(res);
            }
            Cmd::CloseEditor { instance, reply } => {
                match self.instances.get_mut(&instance) {
                    Some(Slot::Vst(inst)) => unsafe { inst.close_editor() },
                    Some(Slot::Ara { doc, .. }) => unsafe { doc.instance.as_mut().unwrap().close_editor() },
                    None => {}
                }
                let _ = reply.send(());
            }
            Cmd::GetState { instance, reply } => {
                let res = match self.instances.get(&instance) {
                    Some(Slot::Vst(inst)) => unsafe { inst.get_state() },
                    Some(Slot::Ara { doc, .. }) => unsafe { doc.instance.as_ref().unwrap().get_state() },
                    None => Err("no such instance".into()),
                };
                let _ = reply.send(res);
            }
            Cmd::SetState { instance, data, reply } => {
                let res = match self.instances.get(&instance) {
                    Some(Slot::Vst(inst)) => unsafe { inst.set_state(&data) },
                    Some(Slot::Ara { doc, .. }) => unsafe { doc.instance.as_ref().unwrap().set_state(&data) },
                    None => Err("no such instance".into()),
                };
                let _ = reply.send(res);
            }
            Cmd::AraAddSource { instance, source_id, name, sample_rate, channels, frames, reply } => {
                let res = match self.instances.get_mut(&instance) {
                    Some(Slot::Ara { staging, next_staging, .. }) => {
                        let idx = *next_staging;
                        *next_staging += 1;
                        staging.insert(idx, Staging {
                            source_id, name, sample_rate,
                            channels: vec![vec![0.0; frames as usize]; channels.max(1) as usize],
                        });
                        Ok(idx)
                    }
                    _ => Err("not an ARA instance".into()),
                };
                let _ = reply.send(res);
            }
            Cmd::AraUpload { instance, source_idx, ch, start, data } => {
                if let Some(Slot::Ara { staging, .. }) = self.instances.get_mut(&instance) {
                    if let Some(st) = staging.get_mut(&source_idx) {
                        if let Some(chan) = st.channels.get_mut(ch as usize) {
                            let start = start as usize;
                            let n = data.len().min(chan.len().saturating_sub(start));
                            chan[start..start + n].copy_from_slice(&data[..n]);
                        }
                    }
                }
            }
            Cmd::AraCommit { instance, source_idx, reply } => {
                let res = match self.instances.get_mut(&instance) {
                    Some(Slot::Ara { doc, staging, .. }) => match staging.remove(&source_idx) {
                        Some(st) => unsafe { doc.add_source(&st.source_id, &st.name, st.sample_rate, st.channels) },
                        None => Err("no staged source".into()),
                    },
                    _ => Err("not an ARA instance".into()),
                };
                let _ = reply.send(res);
            }
            Cmd::AraPlaceRegion { instance, source_id, start, duration, offset, reply } => {
                let res = match self.instances.get_mut(&instance) {
                    Some(Slot::Ara { doc, .. }) => unsafe { doc.place_region(&source_id, start, duration, offset).map(|i| i as u32) },
                    _ => Err("not an ARA instance".into()),
                };
                let _ = reply.send(res);
            }
            Cmd::AraClearRegions { instance, reply } => {
                let res = match self.instances.get_mut(&instance) {
                    Some(Slot::Ara { doc, .. }) => { unsafe { doc.clear_regions(); } Ok(()) }
                    _ => Err("not an ARA instance".into()),
                };
                let _ = reply.send(res);
            }
            Cmd::AraArchive { instance, reply } => {
                let res = match self.instances.get(&instance) {
                    Some(Slot::Ara { doc, .. }) => unsafe { doc.archive() },
                    _ => Err("not an ARA instance".into()),
                };
                let _ = reply.send(res);
            }
            Cmd::AraRestore { instance, data, reply } => {
                let res = match self.instances.get_mut(&instance) {
                    Some(Slot::Ara { doc, .. }) => unsafe { doc.restore(&data) },
                    _ => Err("not an ARA instance".into()),
                };
                let _ = reply.send(res);
            }
            Cmd::AraNotes { instance, source_id, wait_ms, reply } => {
                let res = match self.instances.get(&instance) {
                    Some(Slot::Ara { doc, .. }) => unsafe {
                        let deadline = Instant::now() + Duration::from_millis(wait_ms);
                        loop {
                            doc.tick();
                            host::pump_messages();
                            if !doc.analysis_incomplete(&source_id) || Instant::now() > deadline {
                                break;
                            }
                            std::thread::sleep(Duration::from_millis(50));
                        }
                        doc.tick();
                        doc.read_notes(&source_id)
                    },
                    _ => Err("not an ARA instance".into()),
                };
                let _ = reply.send(res);
            }
        }
    }

    fn idle(&mut self) {
        host::pump_messages();
        if self.last_tick.elapsed() > Duration::from_millis(100) {
            self.last_tick = Instant::now();
            for slot in self.instances.values() {
                if let Slot::Ara { doc, .. } = slot {
                    unsafe { doc.tick(); }
                }
            }
        }
    }
}

fn engine_thread(rx: Receiver<Cmd>) {
    let mut engine = Engine { plugins: Vec::new(), instances: HashMap::new(), next_id: 1, last_tick: Instant::now() };
    loop {
        match rx.recv_timeout(Duration::from_millis(2)) {
            Ok(cmd) => engine.handle(cmd),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => engine.idle(),
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
}

// ---------------------------------------------------------------- ws protocol

fn rpc_call<T>(tx: &Sender<Cmd>, make: impl FnOnce(Sender<T>) -> Cmd) -> Result<T, String> {
    let (reply_tx, reply_rx) = channel();
    tx.send(make(reply_tx)).map_err(|_| "engine gone".to_string())?;
    reply_rx.recv_timeout(Duration::from_secs(150)).map_err(|_| "engine timeout".to_string())
}

fn handle_text(tx: &Sender<Cmd>, msg: &str) -> String {
    let v: Value = match serde_json::from_str(msg) {
        Ok(v) => v,
        Err(e) => return json!({"id": 0, "error": format!("bad json: {e}")}).to_string(),
    };
    let id = v["id"].clone();
    let method = v["method"].as_str().unwrap_or("");
    let p = &v["params"];
    let b64 = base64::engine::general_purpose::STANDARD;

    let result: Result<Value, String> = (|| {
        match method {
            "hello" => Ok(json!({"name": "WaveDAW Bridge", "version": env!("CARGO_PKG_VERSION")})),
            "listPlugins" => {
                let rescan = p["rescan"].as_bool().unwrap_or(false);
                let list = rpc_call(tx, |reply| Cmd::List { rescan, reply })?;
                Ok(serde_json::to_value(list).unwrap())
            }
            "createInstance" | "araCreate" => {
                let plugin_id = p["pluginId"].as_str().ok_or("pluginId required")?.to_string();
                let sample_rate = p["sampleRate"].as_f64().unwrap_or(44100.0);
                let ara = method == "araCreate";
                let (inst, latency, has_editor, licensed) = rpc_call(tx, |reply| Cmd::Create { plugin_id, sample_rate, ara, reply })??;
                Ok(json!({"instance": inst, "latency": latency, "hasEditor": has_editor, "licensed": licensed}))
            }
            "destroyInstance" => {
                let instance = p["instance"].as_u64().ok_or("instance required")? as u32;
                rpc_call(tx, |reply| Cmd::Destroy { instance, reply })?;
                Ok(json!({}))
            }
            "openEditor" => {
                let instance = p["instance"].as_u64().ok_or("instance required")? as u32;
                rpc_call(tx, |reply| Cmd::OpenEditor { instance, reply })??;
                Ok(json!({}))
            }
            "closeEditor" => {
                let instance = p["instance"].as_u64().ok_or("instance required")? as u32;
                rpc_call(tx, |reply| Cmd::CloseEditor { instance, reply })?;
                Ok(json!({}))
            }
            "getState" => {
                let instance = p["instance"].as_u64().ok_or("instance required")? as u32;
                let data = rpc_call(tx, |reply| Cmd::GetState { instance, reply })??;
                Ok(json!({"state": b64.encode(data)}))
            }
            "setState" => {
                let instance = p["instance"].as_u64().ok_or("instance required")? as u32;
                let data = b64.decode(p["state"].as_str().unwrap_or("")).map_err(|e| e.to_string())?;
                rpc_call(tx, |reply| Cmd::SetState { instance, data, reply })??;
                Ok(json!({}))
            }
            "araAddSource" => {
                let instance = p["instance"].as_u64().ok_or("instance required")? as u32;
                let source_id = p["sourceId"].as_str().ok_or("sourceId required")?.to_string();
                let name = p["name"].as_str().unwrap_or("audio").to_string();
                let sample_rate = p["sampleRate"].as_f64().unwrap_or(44100.0);
                let channels = p["channels"].as_u64().unwrap_or(2) as u32;
                let frames = p["frames"].as_u64().unwrap_or(0) as u32;
                let idx = rpc_call(tx, |reply| Cmd::AraAddSource { instance, source_id, name, sample_rate, channels, frames, reply })??;
                Ok(json!(idx))
            }
            "araCommitSource" => {
                let instance = p["instance"].as_u64().ok_or("instance required")? as u32;
                let source_idx = p["sourceIdx"].as_u64().unwrap_or(0) as u32;
                rpc_call(tx, |reply| Cmd::AraCommit { instance, source_idx, reply })??;
                Ok(json!({}))
            }
            "araPlaceRegion" => {
                let instance = p["instance"].as_u64().ok_or("instance required")? as u32;
                let source_id = p["sourceId"].as_str().ok_or("sourceId required")?.to_string();
                let start = p["startSec"].as_f64().unwrap_or(0.0);
                let duration = p["durationSec"].as_f64().unwrap_or(0.0);
                let offset = p["offsetSec"].as_f64().unwrap_or(0.0);
                let idx = rpc_call(tx, |reply| Cmd::AraPlaceRegion { instance, source_id, start, duration, offset, reply })??;
                Ok(json!(idx))
            }
            "araClearRegions" => {
                let instance = p["instance"].as_u64().ok_or("instance required")? as u32;
                rpc_call(tx, |reply| Cmd::AraClearRegions { instance, reply })??;
                Ok(json!({}))
            }
            "araArchive" => {
                let instance = p["instance"].as_u64().ok_or("instance required")? as u32;
                let data = rpc_call(tx, |reply| Cmd::AraArchive { instance, reply })??;
                Ok(json!({"archive": b64.encode(data)}))
            }
            "araRestore" => {
                let instance = p["instance"].as_u64().ok_or("instance required")? as u32;
                let data = b64.decode(p["archive"].as_str().unwrap_or("")).map_err(|e| e.to_string())?;
                rpc_call(tx, |reply| Cmd::AraRestore { instance, data, reply })??;
                Ok(json!({}))
            }
            "araNotes" => {
                let instance = p["instance"].as_u64().ok_or("instance required")? as u32;
                let source_id = p["sourceId"].as_str().ok_or("sourceId required")?.to_string();
                let wait_ms = p["waitMs"].as_u64().unwrap_or(20000);
                let notes = rpc_call(tx, |reply| Cmd::AraNotes { instance, source_id, wait_ms, reply })??;
                let arr: Vec<Value> = notes.iter().map(|(s, d, pn)| json!({"start": s, "duration": d, "pitch": pn})).collect();
                Ok(json!({"notes": arr}))
            }
            _ => Err(format!("unknown method: {method}")),
        }
    })();

    match result {
        Ok(r) => json!({"id": id, "result": r}).to_string(),
        Err(e) => json!({"id": id, "error": e}).to_string(),
    }
}

/// Binary process frame (op=1) -> response frame (op=2), or None.
fn handle_binary(tx: &Sender<Cmd>, data: &[u8]) -> Option<Vec<u8>> {
    if data.is_empty() { return None; }
    match data[0] {
        1 => {
            if data.len() < 24 { return None; }
            let playing = data[1] & 1 != 0;
            let num_midi = u16::from_le_bytes([data[2], data[3]]) as usize;
            let instance = u32::from_le_bytes(data[4..8].try_into().unwrap());
            let seq = u32::from_le_bytes(data[8..12].try_into().unwrap());
            let frames = u32::from_le_bytes(data[12..16].try_into().unwrap()) as usize;
            let song_pos = f64::from_le_bytes(data[16..24].try_into().unwrap());
            let mut off = 24;
            let mut midi = Vec::with_capacity(num_midi);
            for _ in 0..num_midi {
                if off + 8 > data.len() { return None; }
                let o = u32::from_le_bytes(data[off..off + 4].try_into().unwrap());
                midi.push((o, data[off + 4], data[off + 5], data[off + 6]));
                off += 8;
            }
            if off + frames * 8 > data.len() { return None; }
            let mut l = vec![0.0f32; frames];
            let mut r = vec![0.0f32; frames];
            for i in 0..frames {
                l[i] = f32::from_le_bytes(data[off + i * 4..off + i * 4 + 4].try_into().unwrap());
            }
            let roff = off + frames * 4;
            for i in 0..frames {
                r[i] = f32::from_le_bytes(data[roff + i * 4..roff + i * 4 + 4].try_into().unwrap());
            }
            let out = rpc_call(tx, |reply| Cmd::Process { instance, playing, song_pos, midi, l, r, reply }).ok()??;
            let (ol, or) = out;
            let mut resp = Vec::with_capacity(16 + frames * 8);
            resp.push(2u8); resp.extend_from_slice(&[0, 0, 0]);
            resp.extend_from_slice(&instance.to_le_bytes());
            resp.extend_from_slice(&seq.to_le_bytes());
            resp.extend_from_slice(&(frames as u32).to_le_bytes());
            for v in &ol { resp.extend_from_slice(&v.to_le_bytes()); }
            for v in &or { resp.extend_from_slice(&v.to_le_bytes()); }
            Some(resp)
        }
        3 => {
            if data.len() < 16 { return None; }
            let ch = data[1];
            let instance = u32::from_le_bytes(data[4..8].try_into().unwrap());
            let source_idx = u32::from_le_bytes(data[8..12].try_into().unwrap());
            let start = u32::from_le_bytes(data[12..16].try_into().unwrap());
            let n = (data.len() - 16) / 4;
            let mut pcm = vec![0.0f32; n];
            for i in 0..n {
                pcm[i] = f32::from_le_bytes(data[16 + i * 4..16 + i * 4 + 4].try_into().unwrap());
            }
            let _ = tx.send(Cmd::AraUpload { instance, source_idx, ch, start, data: pcm });
            None
        }
        _ => None,
    }
}

fn main() {
    let (tx, rx) = channel::<Cmd>();
    std::thread::Builder::new()
        .name("engine".into())
        .stack_size(8 * 1024 * 1024)
        .spawn(move || engine_thread(rx))
        .unwrap();

    let listener = TcpListener::bind(("127.0.0.1", PORT)).expect("bind failed — is another bridge running?");
    println!("WaveDAW Bridge listening on ws://127.0.0.1:{PORT}");
    println!("Keep this window open while using VST3/ARA plugins from the web app.");

    for stream in listener.incoming() {
        let Ok(stream) = stream else { continue };
        let tx = tx.clone();
        std::thread::spawn(move || {
            stream.set_nodelay(true).ok();
            let mut ws = match tungstenite::accept(stream) {
                Ok(ws) => ws,
                Err(e) => { eprintln!("[ws] handshake failed: {e}"); return; }
            };
            println!("[ws] client connected");
            loop {
                match ws.read() {
                    Ok(tungstenite::Message::Text(t)) => {
                        let resp = handle_text(&tx, &t);
                        if ws.send(tungstenite::Message::Text(resp)).is_err() { break; }
                    }
                    Ok(tungstenite::Message::Binary(b)) => {
                        if let Some(resp) = handle_binary(&tx, &b) {
                            if ws.send(tungstenite::Message::Binary(resp)).is_err() { break; }
                        }
                    }
                    Ok(tungstenite::Message::Close(_)) | Err(_) => break,
                    Ok(_) => {}
                }
            }
            println!("[ws] client disconnected");
        });
    }
}
