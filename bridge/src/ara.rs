// ARA2 hosting. The ARA API is plain C (Celemony ARA_API, Apache-2.0); the
// structs below are transcribed field-for-field from ARAInterface.h.
#![allow(non_snake_case, dead_code, clippy::missing_safety_doc)]

use crate::host::PluginInstance;
use crate::vst3::{Com, IMainFactoryVtbl, IPlugInEntryPoint2Vtbl, IID_ARA_IMAIN_FACTORY, IID_ARA_IPLUGIN_ENTRY_POINT2, K_RESULT_OK, TUID, cstr_to_string, IPluginFactoryVtbl, PClassInfo};
use std::collections::HashMap;
use std::ffi::{c_char, c_void, CString};
use std::sync::Mutex;

pub type ARABool = i32;
pub type ARASize = usize;
pub type ARAInt32 = i32;
pub type ARAInt64 = i64;
pub type Ref = *mut c_void;

pub const ARA_TRUE: ARABool = 1;
pub const ARA_FALSE: ARABool = 0;
pub const GEN_2_0_FINAL: ARAInt32 = 4;
pub const CONTENT_TYPE_NOTES: ARAInt32 = 10;
pub const ROLE_PLAYBACK_RENDERER: u32 = 1 << 0;
pub const ROLE_EDITOR_RENDERER: u32 = 1 << 1;
pub const ROLE_EDITOR_VIEW: u32 = 1 << 2;

// ---------------------------------------------------------------- plugin-side structs

#[repr(C, packed)]
pub struct ARAInterfaceConfiguration {
    pub structSize: ARASize,
    pub desiredApiGeneration: ARAInt32,
    pub assertFunctionAddress: *mut *mut c_void,
}

#[repr(C, packed)]
pub struct ARAFactory {
    pub structSize: ARASize,
    pub lowestSupportedApiGeneration: ARAInt32,
    pub highestSupportedApiGeneration: ARAInt32,
    pub factoryID: *const c_char,
    pub initializeARAWithConfiguration: unsafe extern "C" fn(*const ARAInterfaceConfiguration),
    pub uninitializeARA: unsafe extern "C" fn(),
    pub plugInName: *const c_char,
    pub manufacturerName: *const c_char,
    pub informationURL: *const c_char,
    pub version: *const c_char,
    pub createDocumentControllerWithDocument:
        unsafe extern "C" fn(*const ARADocumentControllerHostInstance, *const ARADocumentProperties) -> *const ARADocumentControllerInstance,
    pub documentArchiveID: *const c_char,
    pub compatibleDocumentArchiveIDsCount: ARASize,
    pub compatibleDocumentArchiveIDs: *const *const c_char,
    pub analyzeableContentTypesCount: ARASize,
    pub analyzeableContentTypes: *const ARAInt32,
    pub supportedPlaybackTransformationFlags: ARAInt32,
    pub supportsStoringAudioFileChunks: ARABool,
}

#[repr(C, packed)]
pub struct ARADocumentProperties {
    pub structSize: ARASize,
    pub name: *const c_char,
}

#[repr(C, packed)]
pub struct ARAMusicalContextProperties {
    pub structSize: ARASize,
    pub name: *const c_char,
    pub orderIndex: ARAInt32,
    pub color: *const c_void,
}

#[repr(C, packed)]
pub struct ARARegionSequenceProperties {
    pub structSize: ARASize,
    pub name: *const c_char,
    pub orderIndex: ARAInt32,
    pub musicalContextRef: Ref,
    pub color: *const c_void,
}

#[repr(C, packed)]
pub struct ARAAudioSourceProperties {
    pub structSize: ARASize,
    pub name: *const c_char,
    pub persistentID: *const c_char,
    pub sampleCount: ARAInt64,
    pub sampleRate: f64,
    pub channelCount: ARAInt32,
    pub merits64BitSamples: ARABool,
}

#[repr(C, packed)]
pub struct ARAAudioModificationProperties {
    pub structSize: ARASize,
    pub name: *const c_char,
    pub persistentID: *const c_char,
}

#[repr(C, packed)]
pub struct ARAPlaybackRegionProperties {
    pub structSize: ARASize,
    pub transformationFlags: ARAInt32,
    pub startInModificationTime: f64,
    pub durationInModificationTime: f64,
    pub startInPlaybackTime: f64,
    pub durationInPlaybackTime: f64,
    pub musicalContextRef: Ref,   // deprecated but part of the ABI
    pub regionSequenceRef: Ref,
    pub name: *const c_char,
    pub color: *const c_void,
}

#[repr(C, packed)]
pub struct ARAContentTimeRange {
    pub start: f64,
    pub duration: f64,
}

#[repr(C, packed)]
pub struct ARAContentNote {
    pub frequency: f32,
    pub pitchNumber: ARAInt32,
    pub volume: f32,
    pub startPosition: f64,
    pub attackDuration: f64,
    pub noteDuration: f64,
    pub signalDuration: f64,
}

/// Full ARADocumentControllerInterface transcription (order is ABI-critical).
#[repr(C, packed)]
pub struct ARADocumentControllerInterface {
    pub structSize: ARASize,
    pub destroyDocumentController: unsafe extern "C" fn(Ref),
    pub getFactory: unsafe extern "C" fn(Ref) -> *const ARAFactory,
    pub beginEditing: unsafe extern "C" fn(Ref),
    pub endEditing: unsafe extern "C" fn(Ref),
    pub notifyModelUpdates: unsafe extern "C" fn(Ref),
    pub beginRestoringDocumentFromArchive: unsafe extern "C" fn(Ref, Ref) -> ARABool,
    pub endRestoringDocumentFromArchive: unsafe extern "C" fn(Ref, Ref) -> ARABool,
    pub storeDocumentToArchive: unsafe extern "C" fn(Ref, Ref) -> ARABool,
    pub updateDocumentProperties: unsafe extern "C" fn(Ref, *const ARADocumentProperties),
    pub createMusicalContext: unsafe extern "C" fn(Ref, Ref, *const ARAMusicalContextProperties) -> Ref,
    pub updateMusicalContextProperties: unsafe extern "C" fn(Ref, Ref, *const ARAMusicalContextProperties),
    pub updateMusicalContextContent: unsafe extern "C" fn(Ref, Ref, *const ARAContentTimeRange, ARAInt32),
    pub destroyMusicalContext: unsafe extern "C" fn(Ref, Ref),
    pub createAudioSource: unsafe extern "C" fn(Ref, Ref, *const ARAAudioSourceProperties) -> Ref,
    pub updateAudioSourceProperties: unsafe extern "C" fn(Ref, Ref, *const ARAAudioSourceProperties),
    pub updateAudioSourceContent: unsafe extern "C" fn(Ref, Ref, *const ARAContentTimeRange, ARAInt32),
    pub enableAudioSourceSamplesAccess: unsafe extern "C" fn(Ref, Ref, ARABool),
    pub deactivateAudioSourceForUndoHistory: unsafe extern "C" fn(Ref, Ref, ARABool),
    pub destroyAudioSource: unsafe extern "C" fn(Ref, Ref),
    pub createAudioModification: unsafe extern "C" fn(Ref, Ref, Ref, *const ARAAudioModificationProperties) -> Ref,
    pub cloneAudioModification: unsafe extern "C" fn(Ref, Ref, Ref, *const ARAAudioModificationProperties) -> Ref,
    pub updateAudioModificationProperties: unsafe extern "C" fn(Ref, Ref, *const ARAAudioModificationProperties),
    pub deactivateAudioModificationForUndoHistory: unsafe extern "C" fn(Ref, Ref, ARABool),
    pub destroyAudioModification: unsafe extern "C" fn(Ref, Ref),
    pub createPlaybackRegion: unsafe extern "C" fn(Ref, Ref, Ref, *const ARAPlaybackRegionProperties) -> Ref,
    pub updatePlaybackRegionProperties: unsafe extern "C" fn(Ref, Ref, *const ARAPlaybackRegionProperties),
    pub destroyPlaybackRegion: unsafe extern "C" fn(Ref, Ref),
    pub isAudioSourceContentAvailable: unsafe extern "C" fn(Ref, Ref, ARAInt32) -> ARABool,
    pub isAudioSourceContentAnalysisIncomplete: unsafe extern "C" fn(Ref, Ref, ARAInt32) -> ARABool,
    pub requestAudioSourceContentAnalysis: unsafe extern "C" fn(Ref, Ref, ARASize, *const ARAInt32),
    pub getAudioSourceContentGrade: unsafe extern "C" fn(Ref, Ref, ARAInt32) -> ARAInt32,
    pub createAudioSourceContentReader: unsafe extern "C" fn(Ref, Ref, ARAInt32, *const ARAContentTimeRange) -> Ref,
    pub isAudioModificationContentAvailable: unsafe extern "C" fn(Ref, Ref, ARAInt32) -> ARABool,
    pub getAudioModificationContentGrade: unsafe extern "C" fn(Ref, Ref, ARAInt32) -> ARAInt32,
    pub createAudioModificationContentReader: unsafe extern "C" fn(Ref, Ref, ARAInt32, *const ARAContentTimeRange) -> Ref,
    pub isPlaybackRegionContentAvailable: unsafe extern "C" fn(Ref, Ref, ARAInt32) -> ARABool,
    pub getPlaybackRegionContentGrade: unsafe extern "C" fn(Ref, Ref, ARAInt32) -> ARAInt32,
    pub createPlaybackRegionContentReader: unsafe extern "C" fn(Ref, Ref, ARAInt32, *const ARAContentTimeRange) -> Ref,
    pub getContentReaderEventCount: unsafe extern "C" fn(Ref, Ref) -> ARAInt32,
    pub getContentReaderDataForEvent: unsafe extern "C" fn(Ref, Ref, ARAInt32) -> *const c_void,
    pub destroyContentReader: unsafe extern "C" fn(Ref, Ref),
    pub createRegionSequence: unsafe extern "C" fn(Ref, Ref, *const ARARegionSequenceProperties) -> Ref,
    pub updateRegionSequenceProperties: unsafe extern "C" fn(Ref, Ref, *const ARARegionSequenceProperties),
    pub destroyRegionSequence: unsafe extern "C" fn(Ref, Ref),
    pub getPlaybackRegionHeadAndTailTime: unsafe extern "C" fn(Ref, Ref, *mut f64, *mut f64),
    pub restoreObjectsFromArchive: unsafe extern "C" fn(Ref, Ref, *const c_void) -> ARABool,
    pub storeObjectsToArchive: unsafe extern "C" fn(Ref, Ref, *const c_void) -> ARABool,
    // ARA 2.0 Final additions — only call these if the plugin's structSize covers them.
    pub getProcessingAlgorithmsCount: unsafe extern "C" fn(Ref) -> ARAInt32,
    pub getProcessingAlgorithmProperties: unsafe extern "C" fn(Ref, ARAInt32) -> *const c_void,
    pub getProcessingAlgorithmForAudioSource: unsafe extern "C" fn(Ref, Ref) -> ARAInt32,
    pub requestProcessingAlgorithmForAudioSource: unsafe extern "C" fn(Ref, Ref, ARAInt32),
    pub isLicensedForCapabilities: unsafe extern "C" fn(Ref, ARABool, ARASize, *const ARAInt32, ARAInt32) -> ARABool,
}

/// Number of bytes the plugin's DocumentControllerInterface must span for
/// `isLicensedForCapabilities` to be callable (structSize + 52 fn pointers).
pub const DCI_SIZE_THROUGH_IS_LICENSED: usize = 8 * 53;

#[repr(C, packed)]
pub struct ARADocumentControllerInstance {
    pub structSize: ARASize,
    pub documentControllerRef: Ref,
    pub documentControllerInterface: *const ARADocumentControllerInterface,
}

#[repr(C, packed)]
pub struct ARAPlaybackRendererInterface {
    pub structSize: ARASize,
    pub addPlaybackRegion: unsafe extern "C" fn(Ref, Ref),
    pub removePlaybackRegion: unsafe extern "C" fn(Ref, Ref),
}

#[repr(C, packed)]
pub struct ARAPlugInExtensionInstance {
    pub structSize: ARASize,
    pub plugInExtensionRef: Ref,
    pub plugInExtensionInterface: *const c_void,
    pub playbackRendererRef: Ref,
    pub playbackRendererInterface: *const ARAPlaybackRendererInterface,
    pub editorRendererRef: Ref,
    pub editorRendererInterface: *const c_void,
    pub editorViewRef: Ref,
    pub editorViewInterface: *const c_void,
}

// ---------------------------------------------------------------- host-side interfaces

#[repr(C, packed)]
pub struct ARAAudioAccessControllerInterface {
    pub structSize: ARASize,
    pub createAudioReaderForSource: unsafe extern "C" fn(Ref, Ref, ARABool) -> Ref,
    pub readAudioSamples: unsafe extern "C" fn(Ref, Ref, ARAInt64, ARAInt64, *const *mut c_void) -> ARABool,
    pub destroyAudioReader: unsafe extern "C" fn(Ref, Ref),
}

#[repr(C, packed)]
pub struct ARAArchivingControllerInterface {
    pub structSize: ARASize,
    pub getArchiveSize: unsafe extern "C" fn(Ref, Ref) -> ARASize,
    pub readBytesFromArchive: unsafe extern "C" fn(Ref, Ref, ARASize, ARASize, *mut u8) -> ARABool,
    pub writeBytesToArchive: unsafe extern "C" fn(Ref, Ref, ARASize, ARASize, *const u8) -> ARABool,
    pub notifyDocumentArchivingProgress: unsafe extern "C" fn(Ref, f32),
    pub notifyDocumentUnarchivingProgress: unsafe extern "C" fn(Ref, f32),
    pub getDocumentArchiveID: unsafe extern "C" fn(Ref, Ref) -> *const c_char,
}

#[repr(C, packed)]
pub struct ARAModelUpdateControllerInterface {
    pub structSize: ARASize,
    pub notifyAudioSourceAnalysisProgress: unsafe extern "C" fn(Ref, Ref, ARAInt32, f32),
    pub notifyAudioSourceContentChanged: unsafe extern "C" fn(Ref, Ref, *const ARAContentTimeRange, ARAInt32),
    pub notifyAudioModificationContentChanged: unsafe extern "C" fn(Ref, Ref, *const ARAContentTimeRange, ARAInt32),
    pub notifyPlaybackRegionContentChanged: unsafe extern "C" fn(Ref, Ref, *const ARAContentTimeRange, ARAInt32),
    pub notifyDocumentDataChanged: unsafe extern "C" fn(Ref),
}

#[repr(C, packed)]
pub struct ARAPlaybackControllerInterface {
    pub structSize: ARASize,
    pub requestStartPlayback: unsafe extern "C" fn(Ref),
    pub requestStopPlayback: unsafe extern "C" fn(Ref),
    pub requestSetPlaybackPosition: unsafe extern "C" fn(Ref, f64),
    pub requestSetCycleRange: unsafe extern "C" fn(Ref, f64, f64),
    pub requestEnableCycle: unsafe extern "C" fn(Ref, ARABool),
}

#[repr(C, packed)]
pub struct ARADocumentControllerHostInstance {
    pub structSize: ARASize,
    pub audioAccessControllerHostRef: Ref,
    pub audioAccessControllerInterface: *const ARAAudioAccessControllerInterface,
    pub archivingControllerHostRef: Ref,
    pub archivingControllerInterface: *const ARAArchivingControllerInterface,
    pub contentAccessControllerHostRef: Ref,
    pub contentAccessControllerInterface: *const c_void,
    pub modelUpdateControllerHostRef: Ref,
    pub modelUpdateControllerInterface: *const ARAModelUpdateControllerInterface,
    pub playbackControllerHostRef: Ref,
    pub playbackControllerInterface: *const ARAPlaybackControllerInterface,
}

// ---------------------------------------------------------------- host callback impls

pub struct SourceData {
    pub persistent_id: CString,
    pub name: CString,
    pub channels: Vec<Vec<f32>>,
    pub sample_rate: f64,
    pub ara_source_ref: Ref,
    pub ara_mod_ref: Ref,
}

struct AudioReader {
    source: *const SourceData,
    use64: bool,
}

/// Diagnostics: how often the plugin actually pulled audio from us.
pub static READER_CREATES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
pub static READ_CALLS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

unsafe extern "C" fn aa_create_reader(_host: Ref, source_host_ref: Ref, use64: ARABool) -> Ref {
    READER_CREATES.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    Box::into_raw(Box::new(AudioReader {
        source: source_host_ref as *const SourceData,
        use64: use64 != 0,
    })) as Ref
}

unsafe extern "C" fn aa_read_samples(_host: Ref, reader_ref: Ref, pos: ARAInt64, count: ARAInt64, buffers: *const *mut c_void) -> ARABool {
    READ_CALLS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let reader = &*(reader_ref as *const AudioReader);
    let src = &*reader.source;
    let frames = src.channels.first().map(|c| c.len() as i64).unwrap_or(0);
    for (ci, ch) in src.channels.iter().enumerate() {
        let out = *buffers.add(ci);
        if out.is_null() { continue; }
        for i in 0..count {
            let p = pos + i;
            let v = if p >= 0 && p < frames { ch[p as usize] } else { 0.0 };
            if reader.use64 {
                *(out as *mut f64).add(i as usize) = v as f64;
            } else {
                *(out as *mut f32).add(i as usize) = v;
            }
        }
    }
    ARA_TRUE
}

unsafe extern "C" fn aa_destroy_reader(_host: Ref, reader_ref: Ref) {
    drop(Box::from_raw(reader_ref as *mut AudioReader));
}

static AUDIO_ACCESS_IFACE: ARAAudioAccessControllerInterface = ARAAudioAccessControllerInterface {
    structSize: std::mem::size_of::<ARAAudioAccessControllerInterface>(),
    createAudioReaderForSource: aa_create_reader,
    readAudioSamples: aa_read_samples,
    destroyAudioReader: aa_destroy_reader,
};

pub struct ArchiveReaderData {
    pub data: Vec<u8>,
    pub archive_id: CString,
}

pub struct ArchiveWriterData {
    pub data: Mutex<Vec<u8>>,
}

unsafe extern "C" fn ar_get_size(_host: Ref, reader: Ref) -> ARASize {
    (*(reader as *const ArchiveReaderData)).data.len()
}
unsafe extern "C" fn ar_read(_host: Ref, reader: Ref, pos: ARASize, len: ARASize, buf: *mut u8) -> ARABool {
    let d = &(*(reader as *const ArchiveReaderData)).data;
    if pos + len > d.len() { return ARA_FALSE; }
    std::ptr::copy_nonoverlapping(d.as_ptr().add(pos), buf, len);
    ARA_TRUE
}
unsafe extern "C" fn ar_write(_host: Ref, writer: Ref, pos: ARASize, len: ARASize, buf: *const u8) -> ARABool {
    let w = &*(writer as *const ArchiveWriterData);
    let mut d = w.data.lock().unwrap();
    if pos + len > d.len() { d.resize(pos + len, 0); }
    std::ptr::copy_nonoverlapping(buf, d.as_mut_ptr().add(pos), len);
    ARA_TRUE
}
unsafe extern "C" fn ar_progress(_host: Ref, _v: f32) {}
unsafe extern "C" fn ar_archive_id(_host: Ref, reader: Ref) -> *const c_char {
    (*(reader as *const ArchiveReaderData)).archive_id.as_ptr()
}

static ARCHIVING_IFACE: ARAArchivingControllerInterface = ARAArchivingControllerInterface {
    structSize: std::mem::size_of::<ARAArchivingControllerInterface>(),
    getArchiveSize: ar_get_size,
    readBytesFromArchive: ar_read,
    writeBytesToArchive: ar_write,
    notifyDocumentArchivingProgress: ar_progress,
    notifyDocumentUnarchivingProgress: ar_progress,
    getDocumentArchiveID: ar_archive_id,
};

/// Per-document host state (analysis progress tracking).
pub struct HostState {
    pub analysis_done: Mutex<HashMap<usize, bool>>, // source host ref -> content changed seen
}

unsafe extern "C" fn mu_analysis_progress(_host: Ref, _src: Ref, _state: ARAInt32, _value: f32) {}
unsafe extern "C" fn mu_source_changed(host: Ref, src: Ref, _range: *const ARAContentTimeRange, _flags: ARAInt32) {
    let hs = &*(host as *const HostState);
    hs.analysis_done.lock().unwrap().insert(src as usize, true);
}
unsafe extern "C" fn mu_mod_changed(_host: Ref, _m: Ref, _range: *const ARAContentTimeRange, _flags: ARAInt32) {}
unsafe extern "C" fn mu_region_changed(_host: Ref, _r: Ref, _range: *const ARAContentTimeRange, _flags: ARAInt32) {}
unsafe extern "C" fn mu_doc_changed(_host: Ref) {}

static MODEL_UPDATE_IFACE: ARAModelUpdateControllerInterface = ARAModelUpdateControllerInterface {
    structSize: std::mem::size_of::<ARAModelUpdateControllerInterface>(),
    notifyAudioSourceAnalysisProgress: mu_analysis_progress,
    notifyAudioSourceContentChanged: mu_source_changed,
    notifyAudioModificationContentChanged: mu_mod_changed,
    notifyPlaybackRegionContentChanged: mu_region_changed,
    notifyDocumentDataChanged: mu_doc_changed,
};

unsafe extern "C" fn pb_start(_h: Ref) {}
unsafe extern "C" fn pb_stop(_h: Ref) {}
unsafe extern "C" fn pb_set_pos(_h: Ref, _p: f64) {}
unsafe extern "C" fn pb_cycle_range(_h: Ref, _p: f64, _d: f64) {}
unsafe extern "C" fn pb_enable_cycle(_h: Ref, _e: ARABool) {}

static PLAYBACK_IFACE: ARAPlaybackControllerInterface = ARAPlaybackControllerInterface {
    structSize: std::mem::size_of::<ARAPlaybackControllerInterface>(),
    requestStartPlayback: pb_start,
    requestStopPlayback: pb_stop,
    requestSetPlaybackPosition: pb_set_pos,
    requestSetCycleRange: pb_cycle_range,
    requestEnableCycle: pb_enable_cycle,
};

static mut ASSERT_FN: *mut c_void = std::ptr::null_mut();

/// Per-factory ARA init refcount (initialize/uninitialize must be paired, not nested).
static ARA_INIT_COUNTS: Mutex<Option<HashMap<usize, u32>>> = Mutex::new(None);

pub unsafe fn ara_initialize(fac: *const ARAFactory) {
    let mut g = ARA_INIT_COUNTS.lock().unwrap();
    let map = g.get_or_insert_with(HashMap::new);
    let count = map.entry(fac as usize).or_insert(0);
    if *count == 0 {
        let f = &*fac;
        let gen = GEN_2_0_FINAL.clamp(f.lowestSupportedApiGeneration, f.highestSupportedApiGeneration);
        let cfg = ARAInterfaceConfiguration {
            structSize: std::mem::size_of::<ARAInterfaceConfiguration>(),
            desiredApiGeneration: gen,
            assertFunctionAddress: std::ptr::addr_of_mut!(ASSERT_FN),
        };
        (f.initializeARAWithConfiguration)(&cfg);
    }
    *count += 1;
}

pub unsafe fn ara_uninitialize(fac: *const ARAFactory) {
    let mut g = ARA_INIT_COUNTS.lock().unwrap();
    if let Some(map) = g.as_mut() {
        if let Some(count) = map.get_mut(&(fac as usize)) {
            *count = count.saturating_sub(1);
            if *count == 0 {
                ((*fac).uninitializeARA)();
            }
        }
    }
}

pub fn audio_access_iface() -> *const ARAAudioAccessControllerInterface { &AUDIO_ACCESS_IFACE }
pub fn archiving_iface() -> *const ARAArchivingControllerInterface { &ARCHIVING_IFACE }
pub fn model_update_iface() -> *const ARAModelUpdateControllerInterface { &MODEL_UPDATE_IFACE }
pub fn playback_iface() -> *const ARAPlaybackControllerInterface { &PLAYBACK_IFACE }

// ---------------------------------------------------------------- ARA document

pub struct AraDoc {
    pub factory: *const ARAFactory,
    pub main_factory_com: Com,
    pub controller_ref: Ref,
    pub controller_iface: *const ARADocumentControllerInterface,
    pub host_instance: Box<ARADocumentControllerHostInstance>,
    pub host_state: Box<HostState>,
    pub musical_context: Ref,
    pub region_sequence: Ref,
    pub sources: HashMap<String, Box<SourceData>>,
    pub regions: Vec<Ref>,
    /// bound VST3 instance (playback renderer); None only during teardown
    pub instance: Option<PluginInstance>,
    pub extension: *const ARAPlugInExtensionInstance,
    pub doc_name: CString,
}

unsafe impl Send for AraDoc {}

impl AraDoc {
    fn iface(&self) -> &ARADocumentControllerInterface {
        unsafe { &*self.controller_iface }
    }

    /// Load an ARA plugin: get ARAFactory, create the document controller and
    /// bind an (unactivated) VST3 instance as playback renderer.
    pub unsafe fn new(path: &std::path::Path, cid: &TUID, sample_rate: f64, max_block: usize) -> Result<AraDoc, String> {
        // create the VST3 instance without activating it (binding must precede setActive)
        let instance = PluginInstance::new_with_options(path, cid, sample_rate, max_block, false)?;
        let f = instance.module.factory;
        let fvt = f.vtbl::<IPluginFactoryVtbl>();

        // find the ARA main factory class
        let n = (fvt.countClasses)(f.0);
        let mut main_factory_com = Com(std::ptr::null_mut());
        for i in 0..n {
            let mut ci: PClassInfo = std::mem::zeroed();
            if (fvt.getClassInfo)(f.0, i, &mut ci) == K_RESULT_OK && cstr_to_string(&ci.category).contains("ARA Main Factory") {
                let mut obj: *mut c_void = std::ptr::null_mut();
                if (fvt.createInstance)(f.0, ci.cid.as_ptr(), IID_ARA_IMAIN_FACTORY.as_ptr(), &mut obj) == K_RESULT_OK && !obj.is_null() {
                    main_factory_com = Com(obj);
                    break;
                }
            }
        }
        if main_factory_com.is_null() {
            return Err("plugin exposes no ARA main factory".into());
        }
        let factory = (main_factory_com.vtbl::<IMainFactoryVtbl>().getFactory)(main_factory_com.0) as *const ARAFactory;
        if factory.is_null() {
            return Err("null ARA factory".into());
        }
        let fac = &*factory;
        ara_initialize(factory);

        let host_state = Box::new(HostState { analysis_done: Mutex::new(HashMap::new()) });
        let host_instance = Box::new(ARADocumentControllerHostInstance {
            structSize: std::mem::size_of::<ARADocumentControllerHostInstance>(),
            audioAccessControllerHostRef: &*host_state as *const HostState as Ref,
            audioAccessControllerInterface: &AUDIO_ACCESS_IFACE,
            archivingControllerHostRef: &*host_state as *const HostState as Ref,
            archivingControllerInterface: &ARCHIVING_IFACE,
            contentAccessControllerHostRef: std::ptr::null_mut(),
            contentAccessControllerInterface: std::ptr::null(),
            modelUpdateControllerHostRef: &*host_state as *const HostState as Ref,
            modelUpdateControllerInterface: &MODEL_UPDATE_IFACE,
            playbackControllerHostRef: &*host_state as *const HostState as Ref,
            playbackControllerInterface: &PLAYBACK_IFACE,
        });

        let doc_name = CString::new("WaveDAW Project").unwrap();
        let doc_props = ARADocumentProperties {
            structSize: std::mem::size_of::<ARADocumentProperties>(),
            name: doc_name.as_ptr(),
        };
        let dc = (fac.createDocumentControllerWithDocument)(&*host_instance, &doc_props);
        if dc.is_null() {
            return Err("createDocumentControllerWithDocument failed".into());
        }
        let controller_ref = (*dc).documentControllerRef;
        let controller_iface = (*dc).documentControllerInterface;

        // musical context + region sequence
        let di = &*controller_iface;
        (di.beginEditing)(controller_ref);
        let ctx_props = ARAMusicalContextProperties {
            structSize: std::mem::size_of::<ARAMusicalContextProperties>(),
            name: std::ptr::null(),
            orderIndex: 0,
            color: std::ptr::null(),
        };
        let musical_context = (di.createMusicalContext)(controller_ref, std::ptr::null_mut(), &ctx_props);
        let seq_props = ARARegionSequenceProperties {
            structSize: std::mem::size_of::<ARARegionSequenceProperties>(),
            name: std::ptr::null(),
            orderIndex: 0,
            musicalContextRef: musical_context,
            color: std::ptr::null(),
        };
        let region_sequence = (di.createRegionSequence)(controller_ref, std::ptr::null_mut(), &seq_props);
        (di.endEditing)(controller_ref);

        // bind the VST3 instance to the document controller
        let entry = instance.component.query(&IID_ARA_IPLUGIN_ENTRY_POINT2)
            .ok_or("component does not expose IPlugInEntryPoint2")?;
        let roles = ROLE_PLAYBACK_RENDERER | ROLE_EDITOR_RENDERER | ROLE_EDITOR_VIEW;
        let ext = (entry.vtbl::<IPlugInEntryPoint2Vtbl>().bindToDocumentControllerWithRoles)(entry.0, controller_ref, roles, roles)
            as *const ARAPlugInExtensionInstance;
        entry.release();
        if ext.is_null() {
            return Err("bindToDocumentControllerWithRoles failed".into());
        }

        let mut instance = instance;
        instance.ara_bound = true;
        instance.activate()?;
        instance.sync_controller();
        let instance = Some(instance);

        Ok(AraDoc {
            factory,
            main_factory_com,
            controller_ref,
            controller_iface,
            host_instance,
            host_state,
            musical_context,
            region_sequence,
            sources: HashMap::new(),
            regions: Vec::new(),
            instance,
            extension: ext,
            doc_name,
        })
    }

    pub unsafe fn add_source(&mut self, id: &str, name: &str, sample_rate: f64, channels: Vec<Vec<f32>>) -> Result<(), String> {
        if self.sources.contains_key(id) {
            self.remove_source(id);
        }
        let mut sd = Box::new(SourceData {
            persistent_id: CString::new(id).map_err(|e| e.to_string())?,
            name: CString::new(name.replace('\0', " ")).unwrap_or_else(|_| CString::new("src").unwrap()),
            channels,
            sample_rate,
            ara_source_ref: std::ptr::null_mut(),
            ara_mod_ref: std::ptr::null_mut(),
        });
        let frames = sd.channels.first().map(|c| c.len()).unwrap_or(0) as i64;
        let di = self.iface();
        (di.beginEditing)(self.controller_ref);
        let props = ARAAudioSourceProperties {
            structSize: std::mem::size_of::<ARAAudioSourceProperties>(),
            name: sd.name.as_ptr(),
            persistentID: sd.persistent_id.as_ptr(),
            sampleCount: frames,
            sampleRate: sample_rate,
            channelCount: sd.channels.len() as i32,
            merits64BitSamples: ARA_FALSE,
        };
        let host_ref = &*sd as *const SourceData as Ref;
        let src_ref = (di.createAudioSource)(self.controller_ref, host_ref, &props);
        if src_ref.is_null() {
            (di.endEditing)(self.controller_ref);
            return Err("createAudioSource failed".into());
        }
        sd.ara_source_ref = src_ref;
        (di.enableAudioSourceSamplesAccess)(self.controller_ref, src_ref, ARA_TRUE);
        let mod_props = ARAAudioModificationProperties {
            structSize: std::mem::size_of::<ARAAudioModificationProperties>(),
            name: std::ptr::null(),
            persistentID: sd.persistent_id.as_ptr(),
        };
        sd.ara_mod_ref = (di.createAudioModification)(self.controller_ref, src_ref, host_ref, &mod_props);
        (di.endEditing)(self.controller_ref);

        // request analysis of notes if the plugin can analyze
        let fac = &*self.factory;
        if fac.analyzeableContentTypesCount > 0 {
            let types = [CONTENT_TYPE_NOTES];
            (di.requestAudioSourceContentAnalysis)(self.controller_ref, src_ref, 1, types.as_ptr());
        }
        self.sources.insert(id.to_string(), sd);
        Ok(())
    }

    pub unsafe fn remove_source(&mut self, id: &str) {
        if let Some(sd) = self.sources.remove(id) {
            let di = self.iface();
            (di.beginEditing)(self.controller_ref);
            if !sd.ara_mod_ref.is_null() { (di.destroyAudioModification)(self.controller_ref, sd.ara_mod_ref); }
            if !sd.ara_source_ref.is_null() {
                (di.enableAudioSourceSamplesAccess)(self.controller_ref, sd.ara_source_ref, ARA_FALSE);
                (di.destroyAudioSource)(self.controller_ref, sd.ara_source_ref);
            }
            (di.endEditing)(self.controller_ref);
        }
    }

    pub unsafe fn clear_regions(&mut self) {
        let di = self.iface();
        let renderer = &*self.extension;
        for &r in &self.regions {
            if !renderer.playbackRendererInterface.is_null() {
                ((*renderer.playbackRendererInterface).removePlaybackRegion)(renderer.playbackRendererRef, r);
            }
        }
        (di.beginEditing)(self.controller_ref);
        for &r in &self.regions {
            (di.destroyPlaybackRegion)(self.controller_ref, r);
        }
        (di.endEditing)(self.controller_ref);
        self.regions.clear();
    }

    pub unsafe fn place_region(&mut self, source_id: &str, timeline_start: f64, duration: f64, source_offset: f64) -> Result<usize, String> {
        let sd = self.sources.get(source_id).ok_or("unknown source")?;
        let di = self.iface();
        (di.beginEditing)(self.controller_ref);
        let props = ARAPlaybackRegionProperties {
            structSize: std::mem::size_of::<ARAPlaybackRegionProperties>(),
            transformationFlags: 0,
            startInModificationTime: source_offset,
            durationInModificationTime: duration,
            startInPlaybackTime: timeline_start,
            durationInPlaybackTime: duration,
            musicalContextRef: self.musical_context,
            regionSequenceRef: self.region_sequence,
            name: std::ptr::null(),
            color: std::ptr::null(),
        };
        let region = (di.createPlaybackRegion)(self.controller_ref, sd.ara_mod_ref, std::ptr::null_mut(), &props);
        (di.endEditing)(self.controller_ref);
        if region.is_null() {
            return Err("createPlaybackRegion failed".into());
        }
        let renderer = &*self.extension;
        if !renderer.playbackRendererInterface.is_null() {
            ((*renderer.playbackRendererInterface).addPlaybackRegion)(renderer.playbackRendererRef, region);
        }
        self.regions.push(region);
        Ok(self.regions.len() - 1)
    }

    /// Store the whole document. Container: [u32 idLen][archiveID][data].
    pub unsafe fn archive(&self) -> Result<Vec<u8>, String> {
        let di = self.iface();
        let writer = ArchiveWriterData { data: Mutex::new(Vec::new()) };
        let ok = (di.storeObjectsToArchive)(self.controller_ref, &writer as *const ArchiveWriterData as Ref, std::ptr::null());
        if ok == ARA_FALSE {
            return Err("storeObjectsToArchive failed".into());
        }
        let data = writer.data.into_inner().unwrap();
        let fac = &*self.factory;
        let id = std::ffi::CStr::from_ptr(fac.documentArchiveID).to_bytes();
        let mut out = Vec::with_capacity(4 + id.len() + data.len());
        out.extend_from_slice(&(id.len() as u32).to_le_bytes());
        out.extend_from_slice(id);
        out.extend_from_slice(&data);
        Ok(out)
    }

    pub unsafe fn restore(&mut self, blob: &[u8]) -> Result<(), String> {
        if blob.len() < 4 { return Err("bad archive".into()); }
        let id_len = u32::from_le_bytes(blob[0..4].try_into().unwrap()) as usize;
        if blob.len() < 4 + id_len { return Err("bad archive".into()); }
        let id = CString::new(&blob[4..4 + id_len]).map_err(|e| e.to_string())?;
        let reader = ArchiveReaderData { data: blob[4 + id_len..].to_vec(), archive_id: id };
        let di = self.iface();
        (di.beginEditing)(self.controller_ref);
        let ok = (di.restoreObjectsFromArchive)(self.controller_ref, &reader as *const ArchiveReaderData as Ref, std::ptr::null());
        (di.endEditing)(self.controller_ref);
        if ok == ARA_FALSE {
            return Err("restoreObjectsFromArchive failed".into());
        }
        Ok(())
    }

    /// Call periodically so the plugin can deliver model update notifications.
    pub unsafe fn tick(&self) {
        (self.iface().notifyModelUpdates)(self.controller_ref);
    }

    /// Whether the plugin's license currently allows content analysis.
    /// Returns None when the plugin doesn't implement the license interface.
    pub unsafe fn is_licensed(&self) -> Option<bool> {
        let di = self.iface();
        if di.structSize < DCI_SIZE_THROUGH_IS_LICENSED {
            return None;
        }
        let types = [CONTENT_TYPE_NOTES];
        Some((di.isLicensedForCapabilities)(self.controller_ref, ARA_FALSE, 1, types.as_ptr(), 0) != 0)
    }

    pub unsafe fn analysis_incomplete(&self, source_id: &str) -> bool {
        match self.sources.get(source_id) {
            Some(sd) => (self.iface().isAudioSourceContentAnalysisIncomplete)(self.controller_ref, sd.ara_source_ref, CONTENT_TYPE_NOTES) != 0,
            None => false,
        }
    }

    /// Read analyzed notes from the plugin (proves real content access).
    pub unsafe fn read_notes(&self, source_id: &str) -> Result<Vec<(f64, f64, i32)>, String> {
        let sd = self.sources.get(source_id).ok_or("unknown source")?;
        let di = self.iface();
        if (di.isAudioSourceContentAvailable)(self.controller_ref, sd.ara_source_ref, CONTENT_TYPE_NOTES) == ARA_FALSE {
            return Ok(Vec::new());
        }
        let reader = (di.createAudioSourceContentReader)(self.controller_ref, sd.ara_source_ref, CONTENT_TYPE_NOTES, std::ptr::null());
        if reader.is_null() {
            return Ok(Vec::new());
        }
        let n = (di.getContentReaderEventCount)(self.controller_ref, reader);
        let mut out = Vec::new();
        for i in 0..n {
            let p = (di.getContentReaderDataForEvent)(self.controller_ref, reader, i) as *const ARAContentNote;
            if !p.is_null() {
                let note = &*p;
                out.push((note.startPosition, note.noteDuration, note.pitchNumber));
            }
        }
        (di.destroyContentReader)(self.controller_ref, reader);
        Ok(out)
    }
}

/// Full teardown in the order required by ARA: regions/sources, then the
/// plugin instance, then the document controller.
pub unsafe fn destroy_ara_doc(mut doc: AraDoc) {
    doc.clear_regions();
    let ids: Vec<String> = doc.sources.keys().cloned().collect();
    for id in ids { doc.remove_source(&id); }
    let controller_ref = doc.controller_ref;
    let di = &*doc.controller_iface;
    (di.beginEditing)(controller_ref);
    if !doc.region_sequence.is_null() { (di.destroyRegionSequence)(controller_ref, doc.region_sequence); doc.region_sequence = std::ptr::null_mut(); }
    if !doc.musical_context.is_null() { (di.destroyMusicalContext)(controller_ref, doc.musical_context); doc.musical_context = std::ptr::null_mut(); }
    (di.endEditing)(controller_ref);
    drop(doc.instance.take()); // plugin instance goes first
    (di.destroyDocumentController)(controller_ref);
    ara_uninitialize(doc.factory);
    doc.main_factory_com.release();
}
