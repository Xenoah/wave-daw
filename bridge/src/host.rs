// VST3 hosting: module loading, plugin scanning, instance lifecycle,
// audio processing and native editor windows.
#![allow(clippy::missing_safety_doc)]

use crate::hostobj::*;
use crate::vst3::*;
use std::ffi::c_void;
use std::path::{Path, PathBuf};

use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress, LoadLibraryW};
use windows_sys::Win32::UI::WindowsAndMessaging::*;

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

pub struct Module {
    pub hmod: isize,
    pub factory: Com,
    pub path: String,
}

impl Module {
    /// Resolve a .vst3 path (single file or bundle directory) to the actual binary.
    pub fn resolve_binary(path: &Path) -> Option<PathBuf> {
        if path.is_file() {
            return Some(path.to_path_buf());
        }
        if path.is_dir() {
            let inner = path.join("Contents").join("x86_64-win");
            if let Ok(rd) = std::fs::read_dir(&inner) {
                for e in rd.flatten() {
                    let p = e.path();
                    if p.extension().map(|x| x.eq_ignore_ascii_case("vst3")).unwrap_or(false) {
                        return Some(p);
                    }
                }
            }
        }
        None
    }

    pub fn load(path: &Path) -> Result<Module, String> {
        let bin = Self::resolve_binary(path).ok_or_else(|| format!("no binary in {}", path.display()))?;
        unsafe {
            let hmod = LoadLibraryW(wide(&bin.to_string_lossy()).as_ptr());
            if hmod.is_null() {
                return Err(format!("LoadLibrary failed for {}", bin.display()));
            }
            // Optional module init
            if let Some(init) = GetProcAddress(hmod, c"InitDll".as_ptr() as _) {
                let f: extern "system" fn() -> bool = std::mem::transmute(init);
                f();
            }
            let gpf = GetProcAddress(hmod, c"GetPluginFactory".as_ptr() as _)
                .ok_or("GetPluginFactory not found")?;
            let f: extern "system" fn() -> *mut c_void = std::mem::transmute(gpf);
            let factory = Com(f());
            if factory.is_null() {
                return Err("null factory".into());
            }
            Ok(Module { hmod: hmod as isize, factory, path: path.to_string_lossy().into_owned() })
        }
    }
}

#[derive(Clone, serde::Serialize)]
pub struct PluginInfo {
    pub id: String,
    pub path: String,
    pub name: String,
    pub vendor: String,
    pub category: String,
    #[serde(rename = "isInstrument")]
    pub is_instrument: bool,
    #[serde(rename = "hasAra")]
    pub has_ara: bool,
    #[serde(skip)]
    pub cid: TUID,
}

#[derive(Clone, serde::Serialize, Debug, PartialEq)]
pub struct PluginParameterInfo {
    pub id: u32,
    pub title: String,
    pub units: String,
    #[serde(rename = "defaultNormalized")]
    pub default_normalized: f64,
    #[serde(rename = "stepCount")]
    pub step_count: i32,
    pub flags: i32,
}

fn utf16_cstr(value: &[u16]) -> String {
    let len = value.iter().position(|ch| *ch == 0).unwrap_or(value.len());
    String::from_utf16_lossy(&value[..len])
}

pub fn default_scan_dirs() -> Vec<PathBuf> {
    let mut v = vec![PathBuf::from(r"C:\Program Files\Common Files\VST3")];
    if let Ok(lad) = std::env::var("LOCALAPPDATA") {
        v.push(PathBuf::from(lad).join("Programs").join("Common").join("VST3"));
    }
    v
}

fn walk_vst3(dir: &Path, out: &mut Vec<PathBuf>) {
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.extension().map(|x| x.eq_ignore_ascii_case("vst3")).unwrap_or(false) {
                out.push(p);
            } else if p.is_dir() {
                walk_vst3(&p, out);
            }
        }
    }
}

pub fn scan_plugins() -> Vec<PluginInfo> {
    let mut files = Vec::new();
    for d in default_scan_dirs() {
        walk_vst3(&d, &mut files);
    }
    let mut out = Vec::new();
    for f in files {
        match scan_one(&f) {
            Ok(mut infos) => out.append(&mut infos),
            Err(e) => eprintln!("[scan] {}: {}", f.display(), e),
        }
    }
    out
}

fn scan_one(path: &Path) -> Result<Vec<PluginInfo>, String> {
    let module = Module::load(path)?;
    let mut out = Vec::new();
    unsafe {
        let f = module.factory;
        let vt = f.vtbl::<IPluginFactoryVtbl>();
        let n = (vt.countClasses)(f.0);
        let f2 = f.query(&IID_IPLUGIN_FACTORY2);
        let mut has_ara = false;
        // first pass: detect ARA main factory class
        for i in 0..n {
            let mut ci: PClassInfo = std::mem::zeroed();
            if (vt.getClassInfo)(f.0, i, &mut ci) == K_RESULT_OK {
                if cstr_to_string(&ci.category).contains("ARA Main Factory") {
                    has_ara = true;
                }
            }
        }
        for i in 0..n {
            let mut ci: PClassInfo = std::mem::zeroed();
            if (vt.getClassInfo)(f.0, i, &mut ci) != K_RESULT_OK {
                continue;
            }
            let category = cstr_to_string(&ci.category);
            if category != "Audio Module Class" {
                continue;
            }
            let mut vendor = String::new();
            let mut is_instrument = false;
            if let Some(f2c) = f2 {
                let mut ci2: PClassInfo2 = std::mem::zeroed();
                if (f2c.vtbl::<IPluginFactory2Vtbl>().getClassInfo2)(f2c.0, i, &mut ci2) == K_RESULT_OK {
                    vendor = cstr_to_string(&ci2.vendor);
                    is_instrument = cstr_to_string(&ci2.subCategories).contains("Instrument");
                }
            }
            out.push(PluginInfo {
                id: format!("{}|{}", path.to_string_lossy(), i),
                path: path.to_string_lossy().into_owned(),
                name: cstr_to_string(&ci.name),
                vendor,
                category,
                is_instrument,
                has_ara,
                cid: ci.cid,
            });
        }
        if let Some(f2c) = f2 { f2c.release(); }
        // keep module loaded (freeing and reloading is risky with some plugins);
        // scan results are cached by the caller.
        std::mem::forget(module);
    }
    Ok(out)
}

struct BusBuf {
    channels: Vec<Vec<f32>>,
    ptrs: Vec<*mut f32>,
}

pub struct EditorWindow {
    pub hwnd: isize,
    pub view: Com,
    pub frame: *mut PlugFrame,
}

pub struct PluginInstance {
    pub module: Module,
    pub component: Com,
    pub controller: Com,
    pub controller_is_component: bool,
    pub processor: Com,
    pub handler: *mut ComponentHandler,
    pub event_list: *mut EventList,
    pub param_changes_in: *mut ParamChanges,
    pub param_changes_out: *mut ParamChanges,
    in_bufs: Vec<BusBuf>,
    out_bufs: Vec<BusBuf>,
    in_bus_structs: Vec<AudioBusBuffers>,
    out_bus_structs: Vec<AudioBusBuffers>,
    pub sample_rate: f64,
    pub max_block: usize,
    pub latency: u32,
    pub editor: Option<EditorWindow>,
    pub tempo: f64,
    /// set when bound to an ARA document controller (keeps doc alive elsewhere)
    pub ara_bound: bool,
}

unsafe impl Send for PluginInstance {}
unsafe impl Send for Module {}

impl PluginInstance {
    pub fn new(path: &Path, cid: &TUID, sample_rate: f64, max_block: usize) -> Result<PluginInstance, String> {
        Self::new_with_options(path, cid, sample_rate, max_block, true)
    }

    pub fn new_with_options(path: &Path, cid: &TUID, sample_rate: f64, max_block: usize, activate: bool) -> Result<PluginInstance, String> {
        unsafe {
            let module = Module::load(path)?;
            let f = module.factory;
            let vt = f.vtbl::<IPluginFactoryVtbl>();
            let mut obj: *mut c_void = std::ptr::null_mut();
            let r = (vt.createInstance)(f.0, cid.as_ptr(), IID_ICOMPONENT.as_ptr(), &mut obj);
            if r != K_RESULT_OK || obj.is_null() {
                return Err(format!("createInstance failed: {r:#x}"));
            }
            let component = Com(obj);
            let host_app = HostApplication::new();

            let cvt = component.vtbl::<IComponentVtbl>();
            (cvt.initialize)(component.0, host_app as *mut c_void);

            // controller: same object or separate class
            let mut controller = Com(std::ptr::null_mut());
            let mut controller_is_component = false;
            if let Some(c) = component.query(&IID_IEDIT_CONTROLLER) {
                controller = c;
                controller_is_component = true;
            } else {
                let mut ctl_cid: TUID = [0; 16];
                if (cvt.getControllerClassId)(component.0, &mut ctl_cid) == K_RESULT_OK {
                    let mut cobj: *mut c_void = std::ptr::null_mut();
                    if (vt.createInstance)(f.0, ctl_cid.as_ptr(), IID_IEDIT_CONTROLLER.as_ptr(), &mut cobj) == K_RESULT_OK && !cobj.is_null() {
                        controller = Com(cobj);
                        let ctlvt = controller.vtbl::<IEditControllerVtbl>();
                        (ctlvt.initialize)(controller.0, host_app as *mut c_void);
                    }
                }
            }

            let handler = ComponentHandler::new();
            if !controller.is_null() {
                let ctlvt = controller.vtbl::<IEditControllerVtbl>();
                (ctlvt.setComponentHandler)(controller.0, handler as *mut c_void);
            }

            // connect component <-> controller
            if !controller.is_null() && !controller_is_component {
                if let (Some(cp1), Some(cp2)) = (component.query(&IID_ICONNECTION_POINT), controller.query(&IID_ICONNECTION_POINT)) {
                    (cp1.vtbl::<IConnectionPointVtbl>().connect)(cp1.0, cp2.0);
                    (cp2.vtbl::<IConnectionPointVtbl>().connect)(cp2.0, cp1.0);
                    // intentionally keep refs (released on drop via component/controller teardown)
                }
            }

            let processor = component.query(&IID_IAUDIO_PROCESSOR).ok_or("no IAudioProcessor")?;

            let mut inst = PluginInstance {
                module, component, controller, controller_is_component, processor,
                handler,
                event_list: EventList::new(),
                param_changes_in: ParamChanges::new(),
                param_changes_out: ParamChanges::new(),
                in_bufs: Vec::new(), out_bufs: Vec::new(),
                in_bus_structs: Vec::new(), out_bus_structs: Vec::new(),
                sample_rate, max_block,
                latency: 0,
                editor: None,
                tempo: 120.0,
                ara_bound: false,
            };
            if activate {
                inst.activate()?;
                inst.sync_controller();
            }
            Ok(inst)
        }
    }

    pub unsafe fn activate(&mut self) -> Result<(), String> {
        let cvt = self.component.vtbl::<IComponentVtbl>();
        let pvt = self.processor.vtbl::<IAudioProcessorVtbl>();

        let n_in = (cvt.getBusCount)(self.component.0, MEDIA_AUDIO, DIR_INPUT);
        let n_out = (cvt.getBusCount)(self.component.0, MEDIA_AUDIO, DIR_OUTPUT);
        let n_ev_in = (cvt.getBusCount)(self.component.0, MEDIA_EVENT, DIR_INPUT);

        // try stereo main buses
        let mut ins: Vec<SpeakerArrangement> = vec![SPEAKER_STEREO; n_in.max(0) as usize];
        let mut outs: Vec<SpeakerArrangement> = vec![SPEAKER_STEREO; n_out.max(0) as usize];
        (pvt.setBusArrangements)(self.processor.0,
            if ins.is_empty() { std::ptr::null_mut() } else { ins.as_mut_ptr() }, n_in,
            if outs.is_empty() { std::ptr::null_mut() } else { outs.as_mut_ptr() }, n_out);

        // allocate buffers based on actual bus infos
        self.in_bufs.clear(); self.out_bufs.clear();
        self.in_bus_structs.clear(); self.out_bus_structs.clear();
        for i in 0..n_in {
            let mut bi: BusInfo = std::mem::zeroed();
            (cvt.getBusInfo)(self.component.0, MEDIA_AUDIO, DIR_INPUT, i, &mut bi);
            let ch = bi.channelCount.max(1) as usize;
            let mut bb = BusBuf { channels: vec![vec![0.0; self.max_block]; ch], ptrs: Vec::new() };
            bb.ptrs = bb.channels.iter_mut().map(|c| c.as_mut_ptr()).collect();
            self.in_bufs.push(bb);
            (cvt.activateBus)(self.component.0, MEDIA_AUDIO, DIR_INPUT, i, u8::from(i == 0));
        }
        for i in 0..n_out {
            let mut bi: BusInfo = std::mem::zeroed();
            (cvt.getBusInfo)(self.component.0, MEDIA_AUDIO, DIR_OUTPUT, i, &mut bi);
            let ch = bi.channelCount.max(1) as usize;
            let mut bb = BusBuf { channels: vec![vec![0.0; self.max_block]; ch], ptrs: Vec::new() };
            bb.ptrs = bb.channels.iter_mut().map(|c| c.as_mut_ptr()).collect();
            self.out_bufs.push(bb);
            (cvt.activateBus)(self.component.0, MEDIA_AUDIO, DIR_OUTPUT, i, u8::from(i == 0));
        }
        for i in 0..n_ev_in {
            (cvt.activateBus)(self.component.0, MEDIA_EVENT, DIR_INPUT, i, u8::from(i == 0));
        }
        for (bufs, structs) in [(&mut self.in_bufs, &mut self.in_bus_structs), (&mut self.out_bufs, &mut self.out_bus_structs)] {
            for b in bufs.iter_mut() {
                structs.push(AudioBusBuffers {
                    numChannels: b.channels.len() as i32,
                    silenceFlags: 0,
                    channelBuffers32: b.ptrs.as_mut_ptr(),
                });
            }
        }

        let mut setup = ProcessSetup {
            processMode: PROCESS_REALTIME,
            symbolicSampleSize: SAMPLE32,
            maxSamplesPerBlock: self.max_block as i32,
            sampleRate: self.sample_rate,
        };
        let r = (pvt.setupProcessing)(self.processor.0, &mut setup);
        if r != K_RESULT_OK && r != K_RESULT_FALSE {
            return Err(format!("setupProcessing failed: {r:#x}"));
        }
        (cvt.setActive)(self.component.0, 1);
        (pvt.setProcessing)(self.processor.0, 1);
        self.latency = (pvt.getLatencySamples)(self.processor.0);
        Ok(())
    }

    /// Sync controller with component state (after component initialization).
    pub unsafe fn sync_controller(&self) {
        if self.controller.is_null() || self.controller_is_component {
            return;
        }
        let stream = MemStream::new(Vec::new());
        let cvt = self.component.vtbl::<IComponentVtbl>();
        if (cvt.getState)(self.component.0, stream as *mut c_void) == K_RESULT_OK {
            (*stream).state.lock().unwrap().1 = 0; // rewind
            let ctlvt = self.controller.vtbl::<IEditControllerVtbl>();
            (ctlvt.setComponentState)(self.controller.0, stream as *mut c_void);
        }
        MemStream::free(stream);
    }

    /// Process a block. `input`: interleaved-planar stereo; `midi`: (offset, on, pitch, vel).
    /// Returns stereo output.
    /// Backward-compatible process entry point without parameter automation.
    pub unsafe fn process(
        &mut self,
        in_l: &[f32], in_r: &[f32],
        midi: &[(u32, u8, u8, u8)],
        playing: bool,
        song_pos_samples: f64,
    ) -> (Vec<f32>, Vec<f32>) {
        self.process_with_params(in_l, in_r, midi, &[], playing, song_pos_samples)
    }

    pub unsafe fn process_with_params(
        &mut self,
        in_l: &[f32], in_r: &[f32],
        midi: &[(u32, u8, u8, u8)],
        params: &[(u32, u32, f64)],
        playing: bool,
        song_pos_samples: f64,
    ) -> (Vec<f32>, Vec<f32>) {
        let frames = in_l.len().min(self.max_block);

        // fill input buffers (bus 0 gets the signal, others silence)
        for (bi, bus) in self.in_bufs.iter_mut().enumerate() {
            for (ci, ch) in bus.channels.iter_mut().enumerate() {
                let src = if bi == 0 { if ci == 0 { Some(in_l) } else if ci == 1 { Some(in_r) } else { None } } else { None };
                match src {
                    Some(s) => ch[..frames].copy_from_slice(&s[..frames]),
                    None => ch[..frames].fill(0.0),
                }
            }
        }
        for bus in self.out_bufs.iter_mut() {
            for ch in bus.channels.iter_mut() {
                ch[..frames].fill(0.0);
            }
        }

        // midi events
        {
            let mut ev = (*self.event_list).events.lock().unwrap();
            ev.clear();
            for &(off, on, pitch, vel) in midi {
                let mut e: Event = std::mem::zeroed();
                e.busIndex = 0;
                e.sampleOffset = off.min(frames as u32 - 1) as i32;
                if on != 0 {
                    e.kind = EVENT_NOTE_ON;
                    e.u.noteOn = NoteOnEvent { channel: 0, pitch: pitch as i16, tuning: 0.0, velocity: vel as f32 / 127.0, length: 0, noteId: -1 };
                } else {
                    e.kind = EVENT_NOTE_OFF;
                    e.u.noteOff = NoteOffEvent { channel: 0, pitch: pitch as i16, velocity: 0.0, noteId: -1, tuning: 0.0 };
                }
                ev.push(e);
            }
        }

        // VST3 values are normalized to [0, 1]. Multiple points for the same
        // parameter retain their sample offsets within this process block.
        (*self.param_changes_in).set_changes(params, frames);
        (*self.param_changes_out).clear();

        let mut ctx = ProcessContext {
            state: (if playing { STATE_PLAYING } else { 0 }) | STATE_TEMPO_VALID | STATE_TIMESIG_VALID | STATE_PROJECT_TIME_MUSIC_VALID,
            sampleRate: self.sample_rate,
            projectTimeSamples: song_pos_samples as i64,
            systemTime: 0,
            continousTimeSamples: song_pos_samples as i64,
            projectTimeMusic: song_pos_samples / self.sample_rate * (self.tempo / 60.0),
            barPositionMusic: 0.0,
            cycleStartMusic: 0.0,
            cycleEndMusic: 0.0,
            tempo: self.tempo,
            timeSigNumerator: 4,
            timeSigDenominator: 4,
            chord: Chord { keyNote: 0, rootNote: 0, chordMask: 0 },
            smpteOffsetSubframes: 0,
            frameRate: FrameRate { framesPerSecond: 30, flags: 0 },
            samplesToNextClock: 0,
        };

        let mut data = ProcessData {
            processMode: PROCESS_REALTIME,
            symbolicSampleSize: SAMPLE32,
            numSamples: frames as i32,
            numInputs: self.in_bus_structs.len() as i32,
            numOutputs: self.out_bus_structs.len() as i32,
            inputs: if self.in_bus_structs.is_empty() { std::ptr::null_mut() } else { self.in_bus_structs.as_mut_ptr() },
            outputs: if self.out_bus_structs.is_empty() { std::ptr::null_mut() } else { self.out_bus_structs.as_mut_ptr() },
            inputParameterChanges: self.param_changes_in as *mut c_void,
            outputParameterChanges: self.param_changes_out as *mut c_void,
            inputEvents: self.event_list as *mut c_void,
            outputEvents: std::ptr::null_mut(),
            processContext: &mut ctx,
        };

        let pvt = self.processor.vtbl::<IAudioProcessorVtbl>();
        (pvt.process)(self.processor.0, &mut data);

        let (mut l, mut r) = (vec![0.0f32; frames], vec![0.0f32; frames]);
        if let Some(bus) = self.out_bufs.first() {
            if let Some(c0) = bus.channels.first() { l.copy_from_slice(&c0[..frames]); }
            match bus.channels.get(1) {
                Some(c1) => r.copy_from_slice(&c1[..frames]),
                None => r.copy_from_slice(&l),
            }
        }
        (l, r)
    }

    pub unsafe fn get_parameters(&self) -> Result<Vec<PluginParameterInfo>, String> {
        if self.controller.is_null() { return Ok(Vec::new()); }
        let ctlvt = self.controller.vtbl::<IEditControllerVtbl>();
        let count = (ctlvt.getParameterCount)(self.controller.0).max(0);
        let mut parameters = Vec::with_capacity(count as usize);
        for index in 0..count {
            let mut info: ParameterInfo = std::mem::zeroed();
            if (ctlvt.getParameterInfo)(self.controller.0, index, &mut info) == K_RESULT_OK {
                parameters.push(PluginParameterInfo {
                    id: info.id,
                    title: utf16_cstr(&info.title),
                    units: utf16_cstr(&info.units),
                    default_normalized: info.defaultNormalizedValue,
                    step_count: info.stepCount,
                    flags: info.flags,
                });
            }
        }
        Ok(parameters)
    }

    pub unsafe fn get_state(&self) -> Result<Vec<u8>, String> {
        let comp_stream = MemStream::new(Vec::new());
        let cvt = self.component.vtbl::<IComponentVtbl>();
        (cvt.getState)(self.component.0, comp_stream as *mut c_void);
        let comp = MemStream::take_data(comp_stream);
        MemStream::free(comp_stream);

        let mut ctrl = Vec::new();
        if !self.controller.is_null() {
            let ctl_stream = MemStream::new(Vec::new());
            let ctlvt = self.controller.vtbl::<IEditControllerVtbl>();
            (ctlvt.getState)(self.controller.0, ctl_stream as *mut c_void);
            ctrl = MemStream::take_data(ctl_stream);
            MemStream::free(ctl_stream);
        }
        let mut out = Vec::with_capacity(8 + comp.len() + ctrl.len());
        out.extend_from_slice(&(comp.len() as u32).to_le_bytes());
        out.extend_from_slice(&comp);
        out.extend_from_slice(&(ctrl.len() as u32).to_le_bytes());
        out.extend_from_slice(&ctrl);
        Ok(out)
    }

    pub unsafe fn set_state(&self, data: &[u8]) -> Result<(), String> {
        if data.len() < 8 { return Err("bad state".into()); }
        let comp_len = u32::from_le_bytes(data[0..4].try_into().unwrap()) as usize;
        if data.len() < 4 + comp_len + 4 { return Err("bad state".into()); }
        let comp = &data[4..4 + comp_len];
        let ctrl_off = 4 + comp_len;
        let ctrl_len = u32::from_le_bytes(data[ctrl_off..ctrl_off + 4].try_into().unwrap()) as usize;
        let ctrl = &data[ctrl_off + 4..(ctrl_off + 4 + ctrl_len).min(data.len())];

        let cvt = self.component.vtbl::<IComponentVtbl>();
        let s1 = MemStream::new(comp.to_vec());
        (cvt.setState)(self.component.0, s1 as *mut c_void);
        MemStream::free(s1);
        if !self.controller.is_null() {
            let ctlvt = self.controller.vtbl::<IEditControllerVtbl>();
            let s2 = MemStream::new(comp.to_vec());
            (ctlvt.setComponentState)(self.controller.0, s2 as *mut c_void);
            MemStream::free(s2);
            if !ctrl.is_empty() {
                let s3 = MemStream::new(ctrl.to_vec());
                (ctlvt.setState)(self.controller.0, s3 as *mut c_void);
                MemStream::free(s3);
            }
        }
        Ok(())
    }

    pub unsafe fn open_editor(&mut self, title: &str) -> Result<(), String> {
        if self.editor.is_some() {
            if let Some(ed) = &self.editor {
                ShowWindow(ed.hwnd as HWND, SW_SHOW);
                SetForegroundWindow(ed.hwnd as HWND);
            }
            return Ok(());
        }
        if self.controller.is_null() { return Err("no edit controller".into()); }
        let ctlvt = self.controller.vtbl::<IEditControllerVtbl>();
        let view_ptr = (ctlvt.createView)(self.controller.0, c"editor".as_ptr() as *const u8);
        if view_ptr.is_null() { return Err("plugin has no editor view".into()); }
        let view = Com(view_ptr);
        let vvt = view.vtbl::<IPlugViewVtbl>();
        if (vvt.isPlatformTypeSupported)(view.0, c"HWND".as_ptr() as *const u8) != K_RESULT_OK {
            view.release();
            return Err("editor does not support HWND".into());
        }
        let mut rect = ViewRect { left: 0, top: 0, right: 800, bottom: 600 };
        (vvt.getSize)(view.0, &mut rect);
        let w = (rect.right - rect.left).max(100);
        let h = (rect.bottom - rect.top).max(100);

        let cls = wide("WaveBridgeEditor");
        let hinst = GetModuleHandleW(std::ptr::null());
        let wc = WNDCLASSW {
            style: CS_HREDRAW | CS_VREDRAW,
            lpfnWndProc: Some(editor_wndproc),
            cbClsExtra: 0, cbWndExtra: 0,
            hInstance: hinst,
            hIcon: std::ptr::null_mut(),
            hCursor: LoadCursorW(std::ptr::null_mut(), IDC_ARROW),
            hbrBackground: std::ptr::null_mut(),
            lpszMenuName: std::ptr::null(),
            lpszClassName: cls.as_ptr(),
        };
        RegisterClassW(&wc); // ok if already registered

        let mut wr = RECT { left: 0, top: 0, right: w, bottom: h };
        AdjustWindowRect(&mut wr, WS_OVERLAPPEDWINDOW & !WS_MAXIMIZEBOX & !WS_THICKFRAME, 0);
        let title_w = wide(title);
        let hwnd = CreateWindowExW(
            0, cls.as_ptr(), title_w.as_ptr(),
            WS_OVERLAPPEDWINDOW & !WS_MAXIMIZEBOX,
            CW_USEDEFAULT, CW_USEDEFAULT, wr.right - wr.left, wr.bottom - wr.top,
            std::ptr::null_mut(), std::ptr::null_mut(), hinst, std::ptr::null(),
        );
        if hwnd.is_null() { view.release(); return Err("CreateWindow failed".into()); }

        let frame = PlugFrame::new();
        *(*frame).hwnd.lock().unwrap() = hwnd as isize;
        (vvt.setFrame)(view.0, frame as *mut c_void);
        let r = (vvt.attached)(view.0, hwnd as *mut c_void, c"HWND".as_ptr() as *const u8);
        if r != K_RESULT_OK {
            DestroyWindow(hwnd);
            view.release();
            return Err(format!("attach failed: {r:#x}"));
        }
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, view.0 as isize);
        ShowWindow(hwnd, SW_SHOW);
        self.editor = Some(EditorWindow { hwnd: hwnd as isize, view, frame });
        Ok(())
    }

    pub unsafe fn close_editor(&mut self) {
        if let Some(ed) = self.editor.take() {
            let vvt = ed.view.vtbl::<IPlugViewVtbl>();
            (vvt.removed)(ed.view.0);
            ed.view.release();
            SetWindowLongPtrW(ed.hwnd as HWND, GWLP_USERDATA, 0);
            DestroyWindow(ed.hwnd as HWND);
        }
    }
}

impl Drop for PluginInstance {
    fn drop(&mut self) {
        unsafe {
            self.close_editor();
            let pvt = self.processor.vtbl::<IAudioProcessorVtbl>();
            (pvt.setProcessing)(self.processor.0, 0);
            let cvt = self.component.vtbl::<IComponentVtbl>();
            (cvt.setActive)(self.component.0, 0);
            if !self.controller.is_null() && !self.controller_is_component {
                let ctlvt = self.controller.vtbl::<IEditControllerVtbl>();
                (ctlvt.terminate)(self.controller.0);
                self.controller.release();
            }
            self.processor.release();
            (cvt.terminate)(self.component.0);
            self.component.release();
            EventList::free(self.event_list);
            ParamChanges::free(self.param_changes_in);
            ParamChanges::free(self.param_changes_out);
            ComponentHandler::free(self.handler);
        }
    }
}

unsafe extern "system" fn editor_wndproc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match msg {
        WM_CLOSE => {
            // just hide; instance owns the window and will destroy it
            ShowWindow(hwnd, SW_HIDE);
            0
        }
        _ => DefWindowProcW(hwnd, msg, wp, lp),
    }
}

/// Pump pending Win32 messages (call regularly on the engine thread).
pub fn pump_messages() {
    unsafe {
        let mut msg: MSG = std::mem::zeroed();
        while PeekMessageW(&mut msg, std::ptr::null_mut(), 0, 0, PM_REMOVE) != 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}
