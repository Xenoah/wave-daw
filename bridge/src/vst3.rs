// Minimal VST3 COM ABI declarations (host side), transcribed from the official
// VST3 pluginterfaces headers (IIDs verified against the SDK sources).
#![allow(non_snake_case, dead_code, clippy::missing_safety_doc)]

use std::ffi::c_void;

pub type Tresult = i32;
pub type TUID = [u8; 16];
pub type TBool = u8;
pub type ParamID = u32;
pub type ParamValue = f64;
pub type UnitID = i32;
pub type SpeakerArrangement = u64;

pub const K_RESULT_OK: Tresult = 0;
pub const K_RESULT_TRUE: Tresult = 0;
pub const K_RESULT_FALSE: Tresult = 1;
pub const K_NO_INTERFACE: Tresult = 0x8000_4002u32 as i32;

/// Replicates INLINE_UID for COM-compatible (Windows) byte order.
pub const fn uid(l1: u32, l2: u32, l3: u32, l4: u32) -> TUID {
    [
        (l1 & 0xff) as u8, ((l1 >> 8) & 0xff) as u8, ((l1 >> 16) & 0xff) as u8, ((l1 >> 24) & 0xff) as u8,
        ((l2 >> 16) & 0xff) as u8, ((l2 >> 24) & 0xff) as u8, (l2 & 0xff) as u8, ((l2 >> 8) & 0xff) as u8,
        ((l3 >> 24) & 0xff) as u8, ((l3 >> 16) & 0xff) as u8, ((l3 >> 8) & 0xff) as u8, (l3 & 0xff) as u8,
        ((l4 >> 24) & 0xff) as u8, ((l4 >> 16) & 0xff) as u8, ((l4 >> 8) & 0xff) as u8, (l4 & 0xff) as u8,
    ]
}

pub const IID_FUNKNOWN: TUID = uid(0x00000000, 0x00000000, 0xC0000000, 0x00000046);
pub const IID_IPLUGIN_FACTORY: TUID = uid(0x7A4D811C, 0x52114A1F, 0xAED9D2EE, 0x0B43BF9F);
pub const IID_IPLUGIN_FACTORY2: TUID = uid(0x0007B650, 0xF24B4C0B, 0xA464EDB9, 0xF00B2ABB);
pub const IID_IPLUGIN_BASE: TUID = uid(0x22888DDB, 0x156E45AE, 0x8358B348, 0x08190625);
pub const IID_ICOMPONENT: TUID = uid(0xE831FF31, 0xF2D54301, 0x928EBBEE, 0x25697802);
pub const IID_IAUDIO_PROCESSOR: TUID = uid(0x42043F99, 0xB7DA453C, 0xA569E79D, 0x9AAEC33D);
pub const IID_IEDIT_CONTROLLER: TUID = uid(0xDCD7BBE3, 0x7742448D, 0xA874AACC, 0x979C759E);
pub const IID_IPLUG_VIEW: TUID = uid(0x5BC32507, 0xD06049EA, 0xA6151B52, 0x2B755B29);
pub const IID_IBSTREAM: TUID = uid(0xC3BF6EA2, 0x30994752, 0x9B6BF990, 0x1EE33E9B);
pub const IID_ICOMPONENT_HANDLER: TUID = uid(0x93A0BEA3, 0x0BD045DB, 0x8E890B0C, 0xC1E46AC6);
pub const IID_ICONNECTION_POINT: TUID = uid(0x70A4156F, 0x6E6E4026, 0x989148BF, 0xAA60D8D1);
pub const IID_IEVENT_LIST: TUID = uid(0x3A2C4214, 0x346349FE, 0xB2C4F397, 0xB9695A44);
pub const IID_IPARAMETER_CHANGES: TUID = uid(0xA4779663, 0x0BB64A56, 0xB44384A8, 0x466FEB9D);
pub const IID_IPARAM_VALUE_QUEUE: TUID = uid(0x01263A18, 0xED074F6F, 0x98C9D356, 0x4686F9BA);
pub const IID_IHOST_APPLICATION: TUID = uid(0x58E595CC, 0xDB2D4969, 0x8B6AAF8C, 0x36A664E5);
pub const IID_IPLUG_FRAME: TUID = uid(0x367FAF01, 0xAFA94693, 0x8D4DA2A0, 0xED0882A3);
// ARA VST3 binding (from ARA_API/ARAVST3.h)
pub const IID_ARA_IMAIN_FACTORY: TUID = uid(0xDB2A1669, 0xFAFD42A5, 0xA82F864F, 0x7B6872EA);
pub const IID_ARA_IPLUGIN_ENTRY_POINT2: TUID = uid(0xCD9A5913, 0xC9EB46D7, 0x96CA53AD, 0xD1DB89F5);

pub const MEDIA_AUDIO: i32 = 0;
pub const MEDIA_EVENT: i32 = 1;
pub const DIR_INPUT: i32 = 0;
pub const DIR_OUTPUT: i32 = 1;
pub const SAMPLE32: i32 = 0;
pub const PROCESS_REALTIME: i32 = 0;
pub const SPEAKER_STEREO: SpeakerArrangement = 0x3;

pub const STATE_PLAYING: u32 = 1 << 1;
pub const STATE_PROJECT_TIME_MUSIC_VALID: u32 = 1 << 9;
pub const STATE_TEMPO_VALID: u32 = 1 << 10;
pub const STATE_TIMESIG_VALID: u32 = 1 << 13;

pub const EVENT_NOTE_ON: u16 = 0;
pub const EVENT_NOTE_OFF: u16 = 1;

// ---------------------------------------------------------------- vtables

#[repr(C)]
pub struct FUnknownVtbl {
    pub queryInterface: unsafe extern "system" fn(*mut c_void, *const TUID, *mut *mut c_void) -> Tresult,
    pub addRef: unsafe extern "system" fn(*mut c_void) -> u32,
    pub release: unsafe extern "system" fn(*mut c_void) -> u32,
}

#[repr(C)]
pub struct PFactoryInfo {
    pub vendor: [u8; 64],
    pub url: [u8; 256],
    pub email: [u8; 128],
    pub flags: i32,
}

#[repr(C)]
pub struct PClassInfo {
    pub cid: TUID,
    pub cardinality: i32,
    pub category: [u8; 32],
    pub name: [u8; 64],
}

#[repr(C)]
pub struct PClassInfo2 {
    pub cid: TUID,
    pub cardinality: i32,
    pub category: [u8; 32],
    pub name: [u8; 64],
    pub classFlags: u32,
    pub subCategories: [u8; 128],
    pub vendor: [u8; 64],
    pub version: [u8; 64],
    pub sdkVersion: [u8; 64],
}

#[repr(C)]
pub struct IPluginFactoryVtbl {
    pub base: FUnknownVtbl,
    pub getFactoryInfo: unsafe extern "system" fn(*mut c_void, *mut PFactoryInfo) -> Tresult,
    pub countClasses: unsafe extern "system" fn(*mut c_void) -> i32,
    pub getClassInfo: unsafe extern "system" fn(*mut c_void, i32, *mut PClassInfo) -> Tresult,
    pub createInstance: unsafe extern "system" fn(*mut c_void, *const u8, *const u8, *mut *mut c_void) -> Tresult,
}

#[repr(C)]
pub struct IPluginFactory2Vtbl {
    pub base: IPluginFactoryVtbl,
    pub getClassInfo2: unsafe extern "system" fn(*mut c_void, i32, *mut PClassInfo2) -> Tresult,
}

#[repr(C)]
pub struct BusInfo {
    pub mediaType: i32,
    pub direction: i32,
    pub channelCount: i32,
    pub name: [u16; 128],
    pub busType: i32,
    pub flags: u32,
}

#[repr(C)]
pub struct RoutingInfo {
    pub mediaType: i32,
    pub busIndex: i32,
    pub channel: i32,
}

#[repr(C)]
pub struct IComponentVtbl {
    pub base: FUnknownVtbl,
    // IPluginBase
    pub initialize: unsafe extern "system" fn(*mut c_void, *mut c_void) -> Tresult,
    pub terminate: unsafe extern "system" fn(*mut c_void) -> Tresult,
    // IComponent
    pub getControllerClassId: unsafe extern "system" fn(*mut c_void, *mut TUID) -> Tresult,
    pub setIoMode: unsafe extern "system" fn(*mut c_void, i32) -> Tresult,
    pub getBusCount: unsafe extern "system" fn(*mut c_void, i32, i32) -> i32,
    pub getBusInfo: unsafe extern "system" fn(*mut c_void, i32, i32, i32, *mut BusInfo) -> Tresult,
    pub getRoutingInfo: unsafe extern "system" fn(*mut c_void, *mut RoutingInfo, *mut RoutingInfo) -> Tresult,
    pub activateBus: unsafe extern "system" fn(*mut c_void, i32, i32, i32, TBool) -> Tresult,
    pub setActive: unsafe extern "system" fn(*mut c_void, TBool) -> Tresult,
    pub setState: unsafe extern "system" fn(*mut c_void, *mut c_void) -> Tresult,
    pub getState: unsafe extern "system" fn(*mut c_void, *mut c_void) -> Tresult,
}

#[repr(C)]
pub struct ProcessSetup {
    pub processMode: i32,
    pub symbolicSampleSize: i32,
    pub maxSamplesPerBlock: i32,
    pub sampleRate: f64,
}

#[repr(C)]
pub struct AudioBusBuffers {
    pub numChannels: i32,
    pub silenceFlags: u64,
    pub channelBuffers32: *mut *mut f32,
}

#[repr(C)]
pub struct Chord {
    pub keyNote: u8,
    pub rootNote: u8,
    pub chordMask: i16,
}

#[repr(C)]
pub struct FrameRate {
    pub framesPerSecond: u32,
    pub flags: u32,
}

#[repr(C)]
pub struct ProcessContext {
    pub state: u32,
    pub sampleRate: f64,
    pub projectTimeSamples: i64,
    pub systemTime: i64,
    pub continousTimeSamples: i64,
    pub projectTimeMusic: f64,
    pub barPositionMusic: f64,
    pub cycleStartMusic: f64,
    pub cycleEndMusic: f64,
    pub tempo: f64,
    pub timeSigNumerator: i32,
    pub timeSigDenominator: i32,
    pub chord: Chord,
    pub smpteOffsetSubframes: i32,
    pub frameRate: FrameRate,
    pub samplesToNextClock: i32,
}

#[repr(C)]
pub struct ProcessData {
    pub processMode: i32,
    pub symbolicSampleSize: i32,
    pub numSamples: i32,
    pub numInputs: i32,
    pub numOutputs: i32,
    pub inputs: *mut AudioBusBuffers,
    pub outputs: *mut AudioBusBuffers,
    pub inputParameterChanges: *mut c_void,
    pub outputParameterChanges: *mut c_void,
    pub inputEvents: *mut c_void,
    pub outputEvents: *mut c_void,
    pub processContext: *mut ProcessContext,
}

/// VST3 parameter metadata returned by IEditController::getParameterInfo.
#[repr(C)]
pub struct ParameterInfo {
    pub id: ParamID,
    pub title: [u16; 128],
    pub shortTitle: [u16; 128],
    pub units: [u16; 128],
    pub stepCount: i32,
    pub defaultNormalizedValue: ParamValue,
    pub unitId: UnitID,
    pub flags: i32,
}

#[repr(C)]
pub struct IAudioProcessorVtbl {
    pub base: FUnknownVtbl,
    pub setBusArrangements: unsafe extern "system" fn(*mut c_void, *mut SpeakerArrangement, i32, *mut SpeakerArrangement, i32) -> Tresult,
    pub getBusArrangement: unsafe extern "system" fn(*mut c_void, i32, i32, *mut SpeakerArrangement) -> Tresult,
    pub canProcessSampleSize: unsafe extern "system" fn(*mut c_void, i32) -> Tresult,
    pub getLatencySamples: unsafe extern "system" fn(*mut c_void) -> u32,
    pub setupProcessing: unsafe extern "system" fn(*mut c_void, *mut ProcessSetup) -> Tresult,
    pub setProcessing: unsafe extern "system" fn(*mut c_void, TBool) -> Tresult,
    pub process: unsafe extern "system" fn(*mut c_void, *mut ProcessData) -> Tresult,
    pub getTailSamples: unsafe extern "system" fn(*mut c_void) -> u32,
}

#[repr(C)]
pub struct IEditControllerVtbl {
    pub base: FUnknownVtbl,
    // IPluginBase
    pub initialize: unsafe extern "system" fn(*mut c_void, *mut c_void) -> Tresult,
    pub terminate: unsafe extern "system" fn(*mut c_void) -> Tresult,
    // IEditController
    pub setComponentState: unsafe extern "system" fn(*mut c_void, *mut c_void) -> Tresult,
    pub setState: unsafe extern "system" fn(*mut c_void, *mut c_void) -> Tresult,
    pub getState: unsafe extern "system" fn(*mut c_void, *mut c_void) -> Tresult,
    pub getParameterCount: unsafe extern "system" fn(*mut c_void) -> i32,
    pub getParameterInfo: unsafe extern "system" fn(*mut c_void, i32, *mut ParameterInfo) -> Tresult,
    pub getParamStringByValue: unsafe extern "system" fn(*mut c_void, ParamID, ParamValue, *mut u16) -> Tresult,
    pub getParamValueByString: unsafe extern "system" fn(*mut c_void, ParamID, *mut u16, *mut ParamValue) -> Tresult,
    pub normalizedParamToPlain: unsafe extern "system" fn(*mut c_void, ParamID, ParamValue) -> ParamValue,
    pub plainParamToNormalized: unsafe extern "system" fn(*mut c_void, ParamID, ParamValue) -> ParamValue,
    pub getParamNormalized: unsafe extern "system" fn(*mut c_void, ParamID) -> ParamValue,
    pub setParamNormalized: unsafe extern "system" fn(*mut c_void, ParamID, ParamValue) -> Tresult,
    pub setComponentHandler: unsafe extern "system" fn(*mut c_void, *mut c_void) -> Tresult,
    pub createView: unsafe extern "system" fn(*mut c_void, *const u8) -> *mut c_void,
}

#[repr(C)]
pub struct ViewRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[repr(C)]
pub struct IPlugViewVtbl {
    pub base: FUnknownVtbl,
    pub isPlatformTypeSupported: unsafe extern "system" fn(*mut c_void, *const u8) -> Tresult,
    pub attached: unsafe extern "system" fn(*mut c_void, *mut c_void, *const u8) -> Tresult,
    pub removed: unsafe extern "system" fn(*mut c_void) -> Tresult,
    pub onWheel: unsafe extern "system" fn(*mut c_void, f32) -> Tresult,
    pub onKeyDown: unsafe extern "system" fn(*mut c_void, u16, i16, i16) -> Tresult,
    pub onKeyUp: unsafe extern "system" fn(*mut c_void, u16, i16, i16) -> Tresult,
    pub getSize: unsafe extern "system" fn(*mut c_void, *mut ViewRect) -> Tresult,
    pub onSize: unsafe extern "system" fn(*mut c_void, *mut ViewRect) -> Tresult,
    pub onFocus: unsafe extern "system" fn(*mut c_void, TBool) -> Tresult,
    pub setFrame: unsafe extern "system" fn(*mut c_void, *mut c_void) -> Tresult,
    pub canResize: unsafe extern "system" fn(*mut c_void) -> Tresult,
    pub checkSizeConstraint: unsafe extern "system" fn(*mut c_void, *mut ViewRect) -> Tresult,
}

#[repr(C)]
pub struct IConnectionPointVtbl {
    pub base: FUnknownVtbl,
    pub connect: unsafe extern "system" fn(*mut c_void, *mut c_void) -> Tresult,
    pub disconnect: unsafe extern "system" fn(*mut c_void, *mut c_void) -> Tresult,
    pub notify: unsafe extern "system" fn(*mut c_void, *mut c_void) -> Tresult,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct NoteOnEvent {
    pub channel: i16,
    pub pitch: i16,
    pub tuning: f32,
    pub velocity: f32,
    pub length: i32,
    pub noteId: i32,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct NoteOffEvent {
    pub channel: i16,
    pub pitch: i16,
    pub velocity: f32,
    pub noteId: i32,
    pub tuning: f32,
}

#[repr(C)]
pub union EventUnion {
    pub noteOn: NoteOnEvent,
    pub noteOff: NoteOffEvent,
    // the C union contains pointer-bearing members (DataEvent etc.), forcing
    // 8-byte alignment; mirror that so the union lands at offset 24
    pub raw: [u64; 5],
}

#[repr(C)]
pub struct Event {
    pub busIndex: i32,
    pub sampleOffset: i32,
    pub ppqPosition: f64,
    pub flags: u16,
    pub kind: u16, // 'type' in the SDK
    pub u: EventUnion,
}

// ---- ARA VST3 binding interfaces ----

#[repr(C)]
pub struct IMainFactoryVtbl {
    pub base: FUnknownVtbl,
    pub getFactory: unsafe extern "system" fn(*mut c_void) -> *const c_void, // *const ARAFactory
}

#[repr(C)]
pub struct IPlugInEntryPoint2Vtbl {
    pub base: FUnknownVtbl,
    pub bindToDocumentControllerWithRoles:
        unsafe extern "system" fn(*mut c_void, *mut c_void, u32, u32) -> *const c_void, // *const ARAPlugInExtensionInstance
}

// ---------------------------------------------------------------- helpers

/// A COM object pointer (opaque object whose first pointer-sized field is the vtable).
#[derive(Clone, Copy)]
pub struct Com(pub *mut c_void);

unsafe impl Send for Com {}

impl Com {
    pub fn is_null(&self) -> bool { self.0.is_null() }

    pub unsafe fn vtbl<T>(&self) -> &T {
        &**(self.0 as *mut *const T)
    }

    pub unsafe fn query(&self, iid: &TUID) -> Option<Com> {
        let mut out: *mut c_void = std::ptr::null_mut();
        let r = (self.vtbl::<FUnknownVtbl>().queryInterface)(self.0, iid, &mut out);
        if r == K_RESULT_OK && !out.is_null() { Some(Com(out)) } else { None }
    }

    pub unsafe fn add_ref(&self) { (self.vtbl::<FUnknownVtbl>().addRef)(self.0); }
    pub unsafe fn release(&self) { if !self.0.is_null() { (self.vtbl::<FUnknownVtbl>().release)(self.0); } }
}

pub fn cstr_to_string(bytes: &[u8]) -> String {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    String::from_utf8_lossy(&bytes[..end]).into_owned()
}
