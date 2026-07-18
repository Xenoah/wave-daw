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

const DEFAULT_PORT: u16 = 17890;

// ---------------------------------------------------------------- engine commands

enum Cmd {
    List { rescan: bool, reply: Sender<Vec<host::PluginInfo>> },
    Create { plugin_id: String, sample_rate: f64, ara: bool, reply: Sender<Result<(u32, u32, bool, Option<bool>), String>> },
    CreateChain { plugin_ids: Vec<String>, sample_rate: f64, reply: Sender<Result<(u32, ChainInfo), String>> },
    ChainAdd { instance: u32, plugin_id: String, index: Option<usize>, reply: Sender<Result<ChainInfo, String>> },
    ChainRemove { instance: u32, plugin_index: usize, reply: Sender<Result<ChainInfo, String>> },
    ChainMove { instance: u32, from: usize, to: usize, reply: Sender<Result<ChainInfo, String>> },
    SetPluginBypass { instance: u32, plugin_index: usize, bypass: bool, reply: Sender<Result<(), String>> },
    Destroy { instance: u32, reply: Sender<()> },
    Process {
        instance: u32,
        playing: bool,
        song_pos: f64,
        midi: Vec<(u32, u8, u8, u8)>,
        params: Vec<(u16, u32, u32, f64)>,
        l: Vec<f32>,
        r: Vec<f32>,
        reply: Sender<Option<(Vec<f32>, Vec<f32>)>>,
    },
    OpenEditor { instance: u32, plugin_index: usize, reply: Sender<Result<(), String>> },
    CloseEditor { instance: u32, plugin_index: usize, reply: Sender<()> },
    GetState { instance: u32, plugin_index: usize, reply: Sender<Result<Vec<u8>, String>> },
    SetState { instance: u32, plugin_index: usize, data: Vec<u8>, reply: Sender<Result<(), String>> },
    GetChainState { instance: u32, reply: Sender<Result<Vec<Vec<u8>>, String>> },
    SetChainState { instance: u32, states: Vec<Vec<u8>>, reply: Sender<Result<(), String>> },
    GetParameters { instance: u32, plugin_index: usize, reply: Sender<Result<Vec<host::PluginParameterInfo>, String>> },
    AraAddSource { instance: u32, source_id: String, name: String, sample_rate: f64, channels: u32, frames: u32, reply: Sender<Result<u32, String>> },
    AraUpload { instance: u32, source_idx: u32, ch: u8, start: u32, data: Vec<f32> },
    AraCommit { instance: u32, source_idx: u32, reply: Sender<Result<(), String>> },
    AraPlaceRegion { instance: u32, source_id: String, start: f64, duration: f64, offset: f64, reply: Sender<Result<u32, String>> },
    AraClearRegions { instance: u32, reply: Sender<Result<(), String>> },
    AraArchive { instance: u32, reply: Sender<Result<Vec<u8>, String>> },
    AraRestore { instance: u32, data: Vec<u8>, reply: Sender<Result<(), String>> },
    AraNotes { instance: u32, source_id: String, wait_ms: u64, reply: Sender<Result<Vec<(f64, f64, i32)>, String>> },
}

#[derive(Clone, serde::Serialize)]
struct ChainPluginInfo {
    index: usize,
    #[serde(rename = "pluginId")]
    plugin_id: String,
    latency: u32,
    #[serde(rename = "hasEditor")]
    has_editor: bool,
    bypass: bool,
}

#[derive(Clone, serde::Serialize)]
struct ChainInfo {
    latency: u32,
    plugins: Vec<ChainPluginInfo>,
}

struct ChainPlugin {
    plugin_id: String,
    instance: host::PluginInstance,
    bypass: bool,
}

struct VstChain {
    sample_rate: f64,
    plugins: Vec<ChainPlugin>,
}

impl VstChain {
    fn info(&self) -> ChainInfo {
        ChainInfo {
            latency: self.plugins.iter().filter(|plugin| !plugin.bypass)
                .fold(0u32, |sum, plugin| sum.saturating_add(plugin.instance.latency)),
            plugins: self.plugins.iter().enumerate().map(|(index, plugin)| ChainPluginInfo {
                index,
                plugin_id: plugin.plugin_id.clone(),
                latency: plugin.instance.latency,
                has_editor: !plugin.instance.controller.is_null(),
                bypass: plugin.bypass,
            }).collect(),
        }
    }
}

struct Staging {
    source_id: String,
    name: String,
    sample_rate: f64,
    channels: Vec<Vec<f32>>,
}

enum Slot {
    Vst(VstChain),
    Ara { doc: ara::AraDoc, staging: HashMap<u32, Staging>, next_staging: u32 },
}

impl Slot {
    fn vst(&self, plugin_index: usize) -> Result<&host::PluginInstance, String> {
        match self {
            Slot::Vst(chain) => chain.plugins.get(plugin_index).map(|plugin| &plugin.instance)
                .ok_or_else(|| "no such plugin index".into()),
            Slot::Ara { doc, .. } if plugin_index == 0 => Ok(doc.instance.as_ref().unwrap()),
            Slot::Ara { .. } => Err("ARA instance only has plugin index 0".into()),
        }
    }

    fn vst_mut(&mut self, plugin_index: usize) -> Result<&mut host::PluginInstance, String> {
        match self {
            Slot::Vst(chain) => chain.plugins.get_mut(plugin_index).map(|plugin| &mut plugin.instance)
                .ok_or_else(|| "no such plugin index".into()),
            Slot::Ara { doc, .. } if plugin_index == 0 => Ok(doc.instance.as_mut().unwrap()),
            Slot::Ara { .. } => Err("ARA instance only has plugin index 0".into()),
        }
    }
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
                        self.instances.insert(id, Slot::Vst(VstChain {
                            sample_rate,
                            plugins: vec![ChainPlugin { plugin_id, instance: inst, bypass: false }],
                        }));
                        self.next_id += 1;
                        Ok((id, latency, has_editor, None))
                    }
                })();
                let _ = reply.send(res);
            }
            Cmd::CreateChain { plugin_ids, sample_rate, reply } => {
                let res = (|| {
                    let mut plugins = Vec::with_capacity(plugin_ids.len());
                    for plugin_id in plugin_ids {
                        let info = self.find_plugin(&plugin_id).ok_or_else(|| format!("unknown plugin id: {plugin_id}"))?;
                        let instance = host::PluginInstance::new(Path::new(&info.path), &info.cid, sample_rate, 512)?;
                        plugins.push(ChainPlugin { plugin_id, instance, bypass: false });
                    }
                    let id = self.next_id;
                    let chain = VstChain { sample_rate, plugins };
                    let info = chain.info();
                    self.instances.insert(id, Slot::Vst(chain));
                    self.next_id += 1;
                    Ok((id, info))
                })();
                let _ = reply.send(res);
            }
            Cmd::ChainAdd { instance, plugin_id, index, reply } => {
                let res = (|| {
                    let sample_rate = match self.instances.get(&instance) {
                        Some(Slot::Vst(chain)) => chain.sample_rate,
                        Some(Slot::Ara { .. }) => return Err("cannot add a VST to an ARA instance".into()),
                        None => return Err("no such instance".into()),
                    };
                    let info = self.find_plugin(&plugin_id).ok_or_else(|| format!("unknown plugin id: {plugin_id}"))?;
                    let plugin = ChainPlugin {
                        plugin_id,
                        instance: host::PluginInstance::new(Path::new(&info.path), &info.cid, sample_rate, 512)?,
                        bypass: false,
                    };
                    let Slot::Vst(chain) = self.instances.get_mut(&instance).unwrap() else { unreachable!() };
                    let index = index.unwrap_or(chain.plugins.len()).min(chain.plugins.len());
                    chain.plugins.insert(index, plugin);
                    Ok(chain.info())
                })();
                let _ = reply.send(res);
            }
            Cmd::ChainRemove { instance, plugin_index, reply } => {
                let res = match self.instances.get_mut(&instance) {
                    Some(Slot::Vst(chain)) if plugin_index < chain.plugins.len() => {
                        chain.plugins.remove(plugin_index);
                        Ok(chain.info())
                    }
                    Some(Slot::Vst(_)) => Err("no such plugin index".into()),
                    Some(Slot::Ara { .. }) => Err("cannot remove the ARA plugin".into()),
                    None => Err("no such instance".into()),
                };
                let _ = reply.send(res);
            }
            Cmd::ChainMove { instance, from, to, reply } => {
                let res = match self.instances.get_mut(&instance) {
                    Some(Slot::Vst(chain)) if from < chain.plugins.len() && to < chain.plugins.len() => {
                        let plugin = chain.plugins.remove(from);
                        chain.plugins.insert(to, plugin);
                        Ok(chain.info())
                    }
                    Some(Slot::Vst(_)) => Err("no such plugin index".into()),
                    Some(Slot::Ara { .. }) => Err("cannot reorder the ARA plugin".into()),
                    None => Err("no such instance".into()),
                };
                let _ = reply.send(res);
            }
            Cmd::SetPluginBypass { instance, plugin_index, bypass, reply } => {
                let res = match self.instances.get_mut(&instance) {
                    Some(Slot::Vst(chain)) => match chain.plugins.get_mut(plugin_index) {
                        Some(plugin) => { plugin.bypass = bypass; Ok(()) }
                        None => Err("no such plugin index".into()),
                    },
                    Some(Slot::Ara { .. }) if plugin_index == 0 => Err("ARA bypass is controlled by the track".into()),
                    Some(Slot::Ara { .. }) => Err("ARA instance only has plugin index 0".into()),
                    None => Err("no such instance".into()),
                };
                let _ = reply.send(res);
            }
            Cmd::Destroy { instance, reply } => {
                if let Some(slot) = self.instances.remove(&instance) {
                    match slot {
                        Slot::Vst(chain) => drop(chain),
                        Slot::Ara { doc, .. } => unsafe { ara::destroy_ara_doc(doc) },
                    }
                }
                let _ = reply.send(());
            }
            Cmd::Process { instance, playing, song_pos, midi, params, l, r, reply } => {
                let out = match self.instances.get_mut(&instance) {
                    Some(Slot::Vst(chain)) => {
                        let mut audio = (l, r);
                        for (plugin_index, plugin) in chain.plugins.iter_mut().enumerate() {
                            if plugin.bypass { continue; }
                            let plugin_params: Vec<_> = params.iter()
                                .filter(|event| event.0 as usize == plugin_index)
                                .map(|event| (event.2, event.1, event.3))
                                .collect();
                            audio = unsafe { plugin.instance.process_with_params(
                                &audio.0, &audio.1, &midi, &plugin_params, playing, song_pos,
                            ) };
                        }
                        Some(audio)
                    }
                    Some(Slot::Ara { doc, .. }) => {
                        let inst = doc.instance.as_mut().unwrap();
                        let plugin_params: Vec<_> = params.iter().filter(|event| event.0 == 0)
                            .map(|event| (event.2, event.1, event.3)).collect();
                        Some(unsafe { inst.process_with_params(&l, &r, &midi, &plugin_params, playing, song_pos) })
                    }
                    None => None,
                };
                let _ = reply.send(out);
            }
            Cmd::OpenEditor { instance, plugin_index, reply } => {
                let res = match self.instances.get_mut(&instance) {
                    Some(slot) => slot.vst_mut(plugin_index).and_then(|inst| unsafe {
                        inst.open_editor("WaveDAW Bridge - Plugin")
                    }),
                    None => Err("no such instance".into()),
                };
                let _ = reply.send(res);
            }
            Cmd::CloseEditor { instance, plugin_index, reply } => {
                match self.instances.get_mut(&instance) {
                    Some(slot) => if let Ok(inst) = slot.vst_mut(plugin_index) { unsafe { inst.close_editor() } },
                    None => {}
                }
                let _ = reply.send(());
            }
            Cmd::GetState { instance, plugin_index, reply } => {
                let res = match self.instances.get(&instance) {
                    Some(slot) => slot.vst(plugin_index).and_then(|inst| unsafe { inst.get_state() }),
                    None => Err("no such instance".into()),
                };
                let _ = reply.send(res);
            }
            Cmd::SetState { instance, plugin_index, data, reply } => {
                let res = match self.instances.get(&instance) {
                    Some(slot) => slot.vst(plugin_index).and_then(|inst| unsafe { inst.set_state(&data) }),
                    None => Err("no such instance".into()),
                };
                let _ = reply.send(res);
            }
            Cmd::GetChainState { instance, reply } => {
                let res = match self.instances.get(&instance) {
                    Some(Slot::Vst(chain)) => chain.plugins.iter()
                        .map(|plugin| unsafe { plugin.instance.get_state() })
                        .collect::<Result<Vec<_>, _>>(),
                    Some(Slot::Ara { .. }) => Err("use getState/araArchive for an ARA instance".into()),
                    None => Err("no such instance".into()),
                };
                let _ = reply.send(res);
            }
            Cmd::SetChainState { instance, states, reply } => {
                let res = match self.instances.get(&instance) {
                    Some(Slot::Vst(chain)) if states.len() == chain.plugins.len() => chain.plugins.iter()
                        .zip(states.iter())
                        .try_for_each(|(plugin, state)| {
                            if state.is_empty() { Ok(()) } else { unsafe { plugin.instance.set_state(state) } }
                        }),
                    Some(Slot::Vst(chain)) => Err(format!(
                        "state count {} does not match plugin count {}", states.len(), chain.plugins.len()
                    )),
                    Some(Slot::Ara { .. }) => Err("use setState/araRestore for an ARA instance".into()),
                    None => Err("no such instance".into()),
                };
                let _ = reply.send(res);
            }
            Cmd::GetParameters { instance, plugin_index, reply } => {
                let res = match self.instances.get(&instance) {
                    Some(slot) => slot.vst(plugin_index).and_then(|inst| unsafe { inst.get_parameters() }),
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
            "hello" => Ok(json!({
                "name": "WaveDAW Bridge",
                "version": env!("CARGO_PKG_VERSION"),
                "protocolVersion": 2,
                "capabilities": ["vstChain", "parameterChanges", "parameterInfo", "pluginBypass"]
            })),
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
            "createChain" => {
                let plugin_ids = p["pluginIds"].as_array().ok_or("pluginIds array required")?.iter()
                    .map(|value| value.as_str().map(str::to_owned).ok_or_else(|| "pluginIds must contain strings".to_string()))
                    .collect::<Result<Vec<_>, _>>()?;
                let sample_rate = p["sampleRate"].as_f64().unwrap_or(44100.0);
                let (instance, info) = rpc_call(tx, |reply| Cmd::CreateChain { plugin_ids, sample_rate, reply })??;
                let mut result = serde_json::to_value(info).unwrap();
                result["instance"] = json!(instance);
                Ok(result)
            }
            "chainAddPlugin" => {
                let instance = p["instance"].as_u64().ok_or("instance required")? as u32;
                let plugin_id = p["pluginId"].as_str().ok_or("pluginId required")?.to_string();
                let index = p["index"].as_u64().map(|value| value as usize);
                let info = rpc_call(tx, |reply| Cmd::ChainAdd { instance, plugin_id, index, reply })??;
                Ok(serde_json::to_value(info).unwrap())
            }
            "chainRemovePlugin" => {
                let instance = p["instance"].as_u64().ok_or("instance required")? as u32;
                let plugin_index = p["pluginIndex"].as_u64().ok_or("pluginIndex required")? as usize;
                let info = rpc_call(tx, |reply| Cmd::ChainRemove { instance, plugin_index, reply })??;
                Ok(serde_json::to_value(info).unwrap())
            }
            "chainMovePlugin" => {
                let instance = p["instance"].as_u64().ok_or("instance required")? as u32;
                let from = p["from"].as_u64().ok_or("from required")? as usize;
                let to = p["to"].as_u64().ok_or("to required")? as usize;
                let info = rpc_call(tx, |reply| Cmd::ChainMove { instance, from, to, reply })??;
                Ok(serde_json::to_value(info).unwrap())
            }
            "setPluginBypass" => {
                let instance = p["instance"].as_u64().ok_or("instance required")? as u32;
                let plugin_index = p["pluginIndex"].as_u64().unwrap_or(0) as usize;
                let bypass = p["bypass"].as_bool().ok_or("bypass required")?;
                rpc_call(tx, |reply| Cmd::SetPluginBypass { instance, plugin_index, bypass, reply })??;
                Ok(json!({}))
            }
            "destroyInstance" => {
                let instance = p["instance"].as_u64().ok_or("instance required")? as u32;
                rpc_call(tx, |reply| Cmd::Destroy { instance, reply })?;
                Ok(json!({}))
            }
            "openEditor" => {
                let instance = p["instance"].as_u64().ok_or("instance required")? as u32;
                let plugin_index = p["pluginIndex"].as_u64().unwrap_or(0) as usize;
                rpc_call(tx, |reply| Cmd::OpenEditor { instance, plugin_index, reply })??;
                Ok(json!({}))
            }
            "closeEditor" => {
                let instance = p["instance"].as_u64().ok_or("instance required")? as u32;
                let plugin_index = p["pluginIndex"].as_u64().unwrap_or(0) as usize;
                rpc_call(tx, |reply| Cmd::CloseEditor { instance, plugin_index, reply })?;
                Ok(json!({}))
            }
            "getState" => {
                let instance = p["instance"].as_u64().ok_or("instance required")? as u32;
                let plugin_index = p["pluginIndex"].as_u64().unwrap_or(0) as usize;
                let data = rpc_call(tx, |reply| Cmd::GetState { instance, plugin_index, reply })??;
                Ok(json!({"state": b64.encode(data)}))
            }
            "setState" => {
                let instance = p["instance"].as_u64().ok_or("instance required")? as u32;
                let plugin_index = p["pluginIndex"].as_u64().unwrap_or(0) as usize;
                let data = b64.decode(p["state"].as_str().unwrap_or("")).map_err(|e| e.to_string())?;
                rpc_call(tx, |reply| Cmd::SetState { instance, plugin_index, data, reply })??;
                Ok(json!({}))
            }
            "getChainState" => {
                let instance = p["instance"].as_u64().ok_or("instance required")? as u32;
                let states = rpc_call(tx, |reply| Cmd::GetChainState { instance, reply })??;
                Ok(json!({"states": states.iter().map(|state| b64.encode(state)).collect::<Vec<_>>() }))
            }
            "setChainState" => {
                let instance = p["instance"].as_u64().ok_or("instance required")? as u32;
                let states = p["states"].as_array().ok_or("states array required")?.iter()
                    .map(|value| match value.as_str() {
                        Some(state) => b64.decode(state).map_err(|error| error.to_string()),
                        None if value.is_null() => Ok(Vec::new()),
                        None => Err("states must contain base64 strings or null".to_string()),
                    })
                    .collect::<Result<Vec<_>, _>>()?;
                rpc_call(tx, |reply| Cmd::SetChainState { instance, states, reply })??;
                Ok(json!({}))
            }
            "getParameters" => {
                let instance = p["instance"].as_u64().ok_or("instance required")? as u32;
                let plugin_index = p["pluginIndex"].as_u64().unwrap_or(0) as usize;
                let parameters = rpc_call(tx, |reply| Cmd::GetParameters { instance, plugin_index, reply })??;
                Ok(serde_json::to_value(parameters).unwrap())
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

struct ProcessRequest {
    playing: bool,
    instance: u32,
    seq: u32,
    frames: usize,
    song_pos: f64,
    midi: Vec<(u32, u8, u8, u8)>,
    params: Vec<(u16, u32, u32, f64)>,
    l: Vec<f32>,
    r: Vec<f32>,
}

fn decode_process_request(data: &[u8]) -> Option<ProcessRequest> {
    if data.len() < 24 || (data[0] != 1 && data[0] != 4) { return None; }
    let playing = data[1] & 1 != 0;
    let num_midi = u16::from_le_bytes([data[2], data[3]]) as usize;
    let instance = u32::from_le_bytes(data[4..8].try_into().ok()?);
    let seq = u32::from_le_bytes(data[8..12].try_into().ok()?);
    let frames = u32::from_le_bytes(data[12..16].try_into().ok()?) as usize;
    let song_pos = f64::from_le_bytes(data[16..24].try_into().ok()?);
    let (num_params, mut off) = if data[0] == 4 {
        if data.len() < 28 { return None; }
        (u16::from_le_bytes([data[24], data[25]]) as usize, 28usize)
    } else {
        (0usize, 24usize)
    };

    let mut midi = Vec::with_capacity(num_midi);
    for _ in 0..num_midi {
        if off.checked_add(8)? > data.len() { return None; }
        let sample_offset = u32::from_le_bytes(data[off..off + 4].try_into().ok()?);
        midi.push((sample_offset, data[off + 4], data[off + 5], data[off + 6]));
        off += 8;
    }

    let mut params = Vec::with_capacity(num_params);
    for _ in 0..num_params {
        if off.checked_add(20)? > data.len() { return None; }
        params.push((
            u16::from_le_bytes(data[off..off + 2].try_into().ok()?),
            u32::from_le_bytes(data[off + 4..off + 8].try_into().ok()?),
            u32::from_le_bytes(data[off + 8..off + 12].try_into().ok()?),
            f64::from_le_bytes(data[off + 12..off + 20].try_into().ok()?),
        ));
        off += 20;
    }

    let audio_bytes = frames.checked_mul(8)?;
    if off.checked_add(audio_bytes)? > data.len() { return None; }
    let mut l = vec![0.0f32; frames];
    let mut r = vec![0.0f32; frames];
    for (index, sample) in l.iter_mut().enumerate() {
        *sample = f32::from_le_bytes(data[off + index * 4..off + index * 4 + 4].try_into().ok()?);
    }
    let right_offset = off + frames * 4;
    for (index, sample) in r.iter_mut().enumerate() {
        *sample = f32::from_le_bytes(data[right_offset + index * 4..right_offset + index * 4 + 4].try_into().ok()?);
    }
    Some(ProcessRequest { playing, instance, seq, frames, song_pos, midi, params, l, r })
}

/// Binary process frame (op=1 legacy or op=4 with automation) -> op=2 response.
fn handle_binary(tx: &Sender<Cmd>, data: &[u8]) -> Option<Vec<u8>> {
    if data.is_empty() { return None; }
    match data[0] {
        1 | 4 => {
            let request = decode_process_request(data)?;
            let out = rpc_call(tx, |reply| Cmd::Process {
                instance: request.instance,
                playing: request.playing,
                song_pos: request.song_pos,
                midi: request.midi,
                params: request.params,
                l: request.l,
                r: request.r,
                reply,
            }).ok()??;
            let (ol, or) = out;
            let frames = request.frames;
            let mut resp = Vec::with_capacity(16 + frames * 8);
            resp.push(2u8); resp.extend_from_slice(&[0, 0, 0]);
            resp.extend_from_slice(&request.instance.to_le_bytes());
            resp.extend_from_slice(&request.seq.to_le_bytes());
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

#[cfg(test)]
mod protocol_tests {
    use super::*;

    fn process_header(op: u8, num_midi: u16, frames: u32) -> Vec<u8> {
        let mut data = vec![op, 1];
        data.extend_from_slice(&num_midi.to_le_bytes());
        data.extend_from_slice(&12u32.to_le_bytes());
        data.extend_from_slice(&34u32.to_le_bytes());
        data.extend_from_slice(&frames.to_le_bytes());
        data.extend_from_slice(&128.5f64.to_le_bytes());
        data
    }

    #[test]
    fn decodes_legacy_op1_without_parameters() {
        let mut data = process_header(1, 1, 2);
        data.extend_from_slice(&1u32.to_le_bytes());
        data.extend_from_slice(&[1, 64, 100, 0]);
        for sample in [0.25f32, 0.5, -0.25, -0.5] {
            data.extend_from_slice(&sample.to_le_bytes());
        }

        let request = decode_process_request(&data).expect("valid op1 frame");
        assert!(request.playing);
        assert_eq!(request.instance, 12);
        assert_eq!(request.seq, 34);
        assert_eq!(request.midi, vec![(1, 1, 64, 100)]);
        assert!(request.params.is_empty());
        assert_eq!(request.l, vec![0.25, 0.5]);
        assert_eq!(request.r, vec![-0.25, -0.5]);
    }

    #[test]
    fn decodes_op4_parameter_records_after_midi() {
        let mut data = process_header(4, 1, 1);
        data.extend_from_slice(&2u16.to_le_bytes());
        data.extend_from_slice(&0u16.to_le_bytes());
        data.extend_from_slice(&0u32.to_le_bytes());
        data.extend_from_slice(&[0, 60, 0, 0]);
        for (plugin, offset, id, value) in [(0u16, 7u32, 99u32, 0.2f64), (2, 11, 101, 0.8)] {
            data.extend_from_slice(&plugin.to_le_bytes());
            data.extend_from_slice(&0u16.to_le_bytes());
            data.extend_from_slice(&offset.to_le_bytes());
            data.extend_from_slice(&id.to_le_bytes());
            data.extend_from_slice(&value.to_le_bytes());
        }
        data.extend_from_slice(&0.125f32.to_le_bytes());
        data.extend_from_slice(&(-0.125f32).to_le_bytes());

        let request = decode_process_request(&data).expect("valid op4 frame");
        assert_eq!(request.params, vec![(0, 7, 99, 0.2), (2, 11, 101, 0.8)]);
        assert_eq!(request.l, vec![0.125]);
        assert_eq!(request.r, vec![-0.125]);
    }

    #[test]
    fn rejects_truncated_op4_records() {
        let mut data = process_header(4, 0, 0);
        data.extend_from_slice(&1u16.to_le_bytes());
        data.extend_from_slice(&0u16.to_le_bytes());
        data.extend_from_slice(&[0; 19]);
        assert!(decode_process_request(&data).is_none());
    }
}

fn main() {
    let (tx, rx) = channel::<Cmd>();
    std::thread::Builder::new()
        .name("engine".into())
        .stack_size(8 * 1024 * 1024)
        .spawn(move || engine_thread(rx))
        .unwrap();

    let port = std::env::var("WAVE_DAW_BRIDGE_PORT").ok()
        .and_then(|value| value.parse::<u16>().ok()).unwrap_or(DEFAULT_PORT);
    let listener = TcpListener::bind(("127.0.0.1", port)).expect("bind failed — is another bridge running?");
    println!("WaveDAW Bridge listening on ws://127.0.0.1:{port}");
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
