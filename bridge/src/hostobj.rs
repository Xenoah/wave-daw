// Host-implemented COM objects handed to plugins: host application (with
// IMessage/IAttributeList support), component handler, memory streams,
// event lists, parameter changes and the plug frame.
#![allow(non_snake_case, dead_code, clippy::missing_safety_doc)]

use crate::vst3::*;
use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;

fn iid_eq(a: *const TUID, b: &TUID) -> bool {
    unsafe { !a.is_null() && *a == *b }
}

/// Common COM header: vtable pointer + refcount. All host objects start with this.
#[repr(C)]
pub struct Header {
    pub vtbl: *const c_void,
    pub refs: AtomicU32,
}

unsafe extern "system" fn add_ref_impl(this: *mut c_void) -> u32 {
    let h = &*(this as *mut Header);
    h.refs.fetch_add(1, Ordering::AcqRel) + 1
}

/// release that drops a Box<T> when refs hit zero.
macro_rules! release_impl {
    ($name:ident, $ty:ty) => {
        unsafe extern "system" fn $name(this: *mut c_void) -> u32 {
            let h = &*(this as *mut Header);
            let n = h.refs.fetch_sub(1, Ordering::AcqRel) - 1;
            if n == 0 {
                drop(Box::from_raw(this as *mut $ty));
            }
            n
        }
    };
}

// ---------------------------------------------------------------- IBStream (memory)

#[repr(C)]
pub struct IBStreamVtbl {
    pub base: FUnknownVtbl,
    pub read: unsafe extern "system" fn(*mut c_void, *mut c_void, i32, *mut i32) -> Tresult,
    pub write: unsafe extern "system" fn(*mut c_void, *mut c_void, i32, *mut i32) -> Tresult,
    pub seek: unsafe extern "system" fn(*mut c_void, i64, i32, *mut i64) -> Tresult,
    pub tell: unsafe extern "system" fn(*mut c_void, *mut i64) -> Tresult,
}

#[repr(C)]
pub struct MemStream {
    hdr: Header,
    pub state: Mutex<(Vec<u8>, usize)>,
}

static MEM_STREAM_VTBL: IBStreamVtbl = IBStreamVtbl {
    base: FUnknownVtbl { queryInterface: ms_qi, addRef: add_ref_impl, release: ms_release },
    read: ms_read, write: ms_write, seek: ms_seek, tell: ms_tell,
};

release_impl!(ms_release, MemStream);

unsafe extern "system" fn ms_qi(this: *mut c_void, iid: *const TUID, out: *mut *mut c_void) -> Tresult {
    if iid_eq(iid, &IID_FUNKNOWN) || iid_eq(iid, &IID_IBSTREAM) {
        add_ref_impl(this);
        *out = this;
        K_RESULT_OK
    } else {
        *out = std::ptr::null_mut();
        K_NO_INTERFACE
    }
}

unsafe extern "system" fn ms_read(this: *mut c_void, buf: *mut c_void, n: i32, read: *mut i32) -> Tresult {
    let s = &*(this as *mut MemStream);
    let mut g = s.state.lock().unwrap();
    let (data, pos) = &mut *g;
    let avail = data.len().saturating_sub(*pos);
    let n = (n.max(0) as usize).min(avail);
    std::ptr::copy_nonoverlapping(data.as_ptr().add(*pos), buf as *mut u8, n);
    *pos += n;
    if !read.is_null() { *read = n as i32; }
    K_RESULT_OK
}

unsafe extern "system" fn ms_write(this: *mut c_void, buf: *mut c_void, n: i32, written: *mut i32) -> Tresult {
    let s = &*(this as *mut MemStream);
    let mut g = s.state.lock().unwrap();
    let (data, pos) = &mut *g;
    let n = n.max(0) as usize;
    if *pos + n > data.len() { data.resize(*pos + n, 0); }
    std::ptr::copy_nonoverlapping(buf as *const u8, data.as_mut_ptr().add(*pos), n);
    *pos += n;
    if !written.is_null() { *written = n as i32; }
    K_RESULT_OK
}

unsafe extern "system" fn ms_seek(this: *mut c_void, pos: i64, mode: i32, out: *mut i64) -> Tresult {
    let s = &*(this as *mut MemStream);
    let mut g = s.state.lock().unwrap();
    let len = g.0.len() as i64;
    let cur = g.1 as i64;
    let target = match mode { 0 => pos, 1 => cur + pos, 2 => len + pos, _ => return K_RESULT_FALSE };
    g.1 = target.clamp(0, i64::MAX) as usize;
    if !out.is_null() { *out = g.1 as i64; }
    K_RESULT_OK
}

unsafe extern "system" fn ms_tell(this: *mut c_void, pos: *mut i64) -> Tresult {
    let s = &*(this as *mut MemStream);
    if !pos.is_null() { *pos = s.state.lock().unwrap().1 as i64; }
    K_RESULT_OK
}

impl MemStream {
    pub fn new(data: Vec<u8>) -> *mut MemStream {
        Box::into_raw(Box::new(MemStream {
            hdr: Header { vtbl: &MEM_STREAM_VTBL as *const _ as *const c_void, refs: AtomicU32::new(1) },
            state: Mutex::new((data, 0)),
        }))
    }
    pub unsafe fn take_data(this: *mut MemStream) -> Vec<u8> {
        (*this).state.lock().unwrap().0.clone()
    }
    pub unsafe fn free(this: *mut MemStream) {
        ms_release(this as *mut c_void);
    }
}

// ---------------------------------------------------------------- IComponentHandler

#[repr(C)]
pub struct IComponentHandlerVtbl {
    pub base: FUnknownVtbl,
    pub beginEdit: unsafe extern "system" fn(*mut c_void, ParamID) -> Tresult,
    pub performEdit: unsafe extern "system" fn(*mut c_void, ParamID, ParamValue) -> Tresult,
    pub endEdit: unsafe extern "system" fn(*mut c_void, ParamID) -> Tresult,
    pub restartComponent: unsafe extern "system" fn(*mut c_void, i32) -> Tresult,
}

#[repr(C)]
pub struct ComponentHandler {
    hdr: Header,
    /// (param id, normalized value) edits performed via the plugin editor
    pub edits: Mutex<Vec<(u32, f64)>>,
}

static COMPONENT_HANDLER_VTBL: IComponentHandlerVtbl = IComponentHandlerVtbl {
    base: FUnknownVtbl { queryInterface: ch_qi, addRef: add_ref_impl, release: ch_release },
    beginEdit: ch_begin, performEdit: ch_perform, endEdit: ch_begin, restartComponent: ch_restart,
};

release_impl!(ch_release, ComponentHandler);

unsafe extern "system" fn ch_qi(this: *mut c_void, iid: *const TUID, out: *mut *mut c_void) -> Tresult {
    if iid_eq(iid, &IID_FUNKNOWN) || iid_eq(iid, &IID_ICOMPONENT_HANDLER) {
        add_ref_impl(this); *out = this; K_RESULT_OK
    } else { *out = std::ptr::null_mut(); K_NO_INTERFACE }
}
unsafe extern "system" fn ch_begin(_this: *mut c_void, _id: ParamID) -> Tresult { K_RESULT_OK }
unsafe extern "system" fn ch_perform(this: *mut c_void, id: ParamID, v: ParamValue) -> Tresult {
    let h = &*(this as *mut ComponentHandler);
    h.edits.lock().unwrap().push((id, v));
    K_RESULT_OK
}
unsafe extern "system" fn ch_restart(_this: *mut c_void, _flags: i32) -> Tresult { K_RESULT_OK }

impl ComponentHandler {
    pub fn new() -> *mut ComponentHandler {
        Box::into_raw(Box::new(ComponentHandler {
            hdr: Header { vtbl: &COMPONENT_HANDLER_VTBL as *const _ as *const c_void, refs: AtomicU32::new(1) },
            edits: Mutex::new(Vec::new()),
        }))
    }

    pub unsafe fn free(this: *mut ComponentHandler) {
        ch_release(this as *mut c_void);
    }
}

// ---------------------------------------------------------------- IEventList

#[repr(C)]
pub struct IEventListVtbl {
    pub base: FUnknownVtbl,
    pub getEventCount: unsafe extern "system" fn(*mut c_void) -> i32,
    pub getEvent: unsafe extern "system" fn(*mut c_void, i32, *mut Event) -> Tresult,
    pub addEvent: unsafe extern "system" fn(*mut c_void, *mut Event) -> Tresult,
}

#[repr(C)]
pub struct EventList {
    hdr: Header,
    pub events: Mutex<Vec<Event>>,
}

static EVENT_LIST_VTBL: IEventListVtbl = IEventListVtbl {
    base: FUnknownVtbl { queryInterface: el_qi, addRef: add_ref_impl, release: el_release },
    getEventCount: el_count, getEvent: el_get, addEvent: el_add,
};

release_impl!(el_release, EventList);

unsafe extern "system" fn el_qi(this: *mut c_void, iid: *const TUID, out: *mut *mut c_void) -> Tresult {
    if iid_eq(iid, &IID_FUNKNOWN) || iid_eq(iid, &IID_IEVENT_LIST) {
        add_ref_impl(this); *out = this; K_RESULT_OK
    } else { *out = std::ptr::null_mut(); K_NO_INTERFACE }
}
unsafe extern "system" fn el_count(this: *mut c_void) -> i32 {
    (*(this as *mut EventList)).events.lock().unwrap().len() as i32
}
unsafe extern "system" fn el_get(this: *mut c_void, i: i32, e: *mut Event) -> Tresult {
    let list = (*(this as *mut EventList)).events.lock().unwrap();
    if let Some(ev) = list.get(i as usize) {
        std::ptr::copy_nonoverlapping(ev as *const Event, e, 1);
        K_RESULT_OK
    } else { K_RESULT_FALSE }
}
unsafe extern "system" fn el_add(this: *mut c_void, e: *mut Event) -> Tresult {
    (*(this as *mut EventList)).events.lock().unwrap().push(std::ptr::read(e));
    K_RESULT_OK
}

impl EventList {
    pub fn new() -> *mut EventList {
        Box::into_raw(Box::new(EventList {
            hdr: Header { vtbl: &EVENT_LIST_VTBL as *const _ as *const c_void, refs: AtomicU32::new(1) },
            events: Mutex::new(Vec::new()),
        }))
    }

    pub unsafe fn free(this: *mut EventList) {
        el_release(this as *mut c_void);
    }
}

// ---------------------------------------------------------------- IParameterChanges / IParamValueQueue

#[repr(C)]
pub struct IParamValueQueueVtbl {
    pub base: FUnknownVtbl,
    pub getParameterId: unsafe extern "system" fn(*mut c_void) -> ParamID,
    pub getPointCount: unsafe extern "system" fn(*mut c_void) -> i32,
    pub getPoint: unsafe extern "system" fn(*mut c_void, i32, *mut i32, *mut ParamValue) -> Tresult,
    pub addPoint: unsafe extern "system" fn(*mut c_void, i32, ParamValue, *mut i32) -> Tresult,
}

#[repr(C)]
pub struct ParamValueQueue {
    hdr: Header,
    id: ParamID,
    points: Mutex<Vec<(i32, ParamValue)>>,
}

static PARAM_VALUE_QUEUE_VTBL: IParamValueQueueVtbl = IParamValueQueueVtbl {
    base: FUnknownVtbl { queryInterface: pvq_qi, addRef: add_ref_impl, release: pvq_release },
    getParameterId: pvq_id, getPointCount: pvq_count, getPoint: pvq_get, addPoint: pvq_add,
};

release_impl!(pvq_release, ParamValueQueue);

unsafe extern "system" fn pvq_qi(this: *mut c_void, iid: *const TUID, out: *mut *mut c_void) -> Tresult {
    if iid_eq(iid, &IID_FUNKNOWN) || iid_eq(iid, &IID_IPARAM_VALUE_QUEUE) {
        add_ref_impl(this); *out = this; K_RESULT_OK
    } else { *out = std::ptr::null_mut(); K_NO_INTERFACE }
}
unsafe extern "system" fn pvq_id(this: *mut c_void) -> ParamID {
    (*(this as *mut ParamValueQueue)).id
}
unsafe extern "system" fn pvq_count(this: *mut c_void) -> i32 {
    (*(this as *mut ParamValueQueue)).points.lock().unwrap().len() as i32
}
unsafe extern "system" fn pvq_get(this: *mut c_void, i: i32, offset: *mut i32, value: *mut ParamValue) -> Tresult {
    let queue = &*(this as *mut ParamValueQueue);
    let points = queue.points.lock().unwrap();
    match points.get(i as usize) {
        Some((point_offset, point_value)) => {
            if !offset.is_null() { *offset = *point_offset; }
            if !value.is_null() { *value = *point_value; }
            K_RESULT_OK
        }
        None => K_RESULT_FALSE,
    }
}
unsafe extern "system" fn pvq_add(this: *mut c_void, offset: i32, value: ParamValue, index: *mut i32) -> Tresult {
    let queue = &*(this as *mut ParamValueQueue);
    let mut points = queue.points.lock().unwrap();
    points.push((offset.max(0), value.clamp(0.0, 1.0)));
    if !index.is_null() { *index = points.len() as i32 - 1; }
    K_RESULT_OK
}

impl ParamValueQueue {
    fn new(id: ParamID) -> *mut ParamValueQueue {
        Box::into_raw(Box::new(ParamValueQueue {
            hdr: Header { vtbl: &PARAM_VALUE_QUEUE_VTBL as *const _ as *const c_void, refs: AtomicU32::new(1) },
            id,
            points: Mutex::new(Vec::new()),
        }))
    }
}

#[repr(C)]
pub struct IParameterChangesVtbl {
    pub base: FUnknownVtbl,
    pub getParameterCount: unsafe extern "system" fn(*mut c_void) -> i32,
    pub getParameterData: unsafe extern "system" fn(*mut c_void, i32) -> *mut c_void,
    pub addParameterData: unsafe extern "system" fn(*mut c_void, *const ParamID, *mut i32) -> *mut c_void,
}

#[repr(C)]
pub struct ParamChanges {
    hdr: Header,
    queues: Mutex<Vec<*mut ParamValueQueue>>,
}

static PARAM_CHANGES_VTBL: IParameterChangesVtbl = IParameterChangesVtbl {
    base: FUnknownVtbl { queryInterface: pc_qi, addRef: add_ref_impl, release: pc_release },
    getParameterCount: pc_count, getParameterData: pc_data, addParameterData: pc_add,
};

unsafe extern "system" fn pc_release(this: *mut c_void) -> u32 {
    let h = &*(this as *mut Header);
    let n = h.refs.fetch_sub(1, Ordering::AcqRel) - 1;
    if n == 0 {
        let changes = Box::from_raw(this as *mut ParamChanges);
        for queue in changes.queues.lock().unwrap().drain(..) {
            pvq_release(queue as *mut c_void);
        }
    }
    n
}

unsafe extern "system" fn pc_qi(this: *mut c_void, iid: *const TUID, out: *mut *mut c_void) -> Tresult {
    if iid_eq(iid, &IID_FUNKNOWN) || iid_eq(iid, &IID_IPARAMETER_CHANGES) {
        add_ref_impl(this); *out = this; K_RESULT_OK
    } else { *out = std::ptr::null_mut(); K_NO_INTERFACE }
}
unsafe extern "system" fn pc_count(this: *mut c_void) -> i32 {
    (*(this as *mut ParamChanges)).queues.lock().unwrap().len() as i32
}
unsafe extern "system" fn pc_data(this: *mut c_void, i: i32) -> *mut c_void {
    (*(this as *mut ParamChanges)).queues.lock().unwrap()
        .get(i as usize).copied().unwrap_or(std::ptr::null_mut()) as *mut c_void
}
unsafe extern "system" fn pc_add(this: *mut c_void, id: *const ParamID, idx: *mut i32) -> *mut c_void {
    if id.is_null() { return std::ptr::null_mut(); }
    let changes = &*(this as *mut ParamChanges);
    let mut queues = changes.queues.lock().unwrap();
    if let Some((i, queue)) = queues.iter().enumerate().find(|(_, queue)| (*(**queue)).id == *id) {
        if !idx.is_null() { *idx = i as i32; }
        return *queue as *mut c_void;
    }
    let queue = ParamValueQueue::new(*id);
    queues.push(queue);
    if !idx.is_null() { *idx = queues.len() as i32 - 1; }
    queue as *mut c_void
}

impl ParamChanges {
    pub fn new() -> *mut ParamChanges {
        Box::into_raw(Box::new(ParamChanges {
            hdr: Header { vtbl: &PARAM_CHANGES_VTBL as *const _ as *const c_void, refs: AtomicU32::new(1) },
            queues: Mutex::new(Vec::new()),
        }))
    }

    /// Replace all parameter queues with the changes for the next process block.
    pub unsafe fn set_changes(&self, changes: &[(u32, u32, f64)], frames: usize) {
        self.clear();
        for &(id, sample_offset, value) in changes {
            let mut queue_index = 0;
            let queue = pc_add(self as *const _ as *mut c_void, &id, &mut queue_index);
            if !queue.is_null() {
                let offset = if frames == 0 { 0 } else { sample_offset.min(frames as u32 - 1) as i32 };
                pvq_add(queue, offset, value, std::ptr::null_mut());
            }
        }
    }

    pub unsafe fn clear(&self) {
        for queue in self.queues.lock().unwrap().drain(..) {
            pvq_release(queue as *mut c_void);
        }
    }

    pub unsafe fn free(this: *mut ParamChanges) {
        pc_release(this as *mut c_void);
    }
}

#[cfg(test)]
mod param_changes_tests {
    use super::*;

    #[test]
    fn groups_points_by_parameter_and_preserves_sample_offsets() {
        unsafe {
            let changes = ParamChanges::new();
            (*changes).set_changes(&[(7, 3, 0.25), (9, 5, 0.75), (7, 99, 1.5)], 8);
            assert_eq!(pc_count(changes as *mut c_void), 2);

            let queue = pc_data(changes as *mut c_void, 0);
            assert_eq!(pvq_id(queue), 7);
            assert_eq!(pvq_count(queue), 2);
            let (mut offset, mut value) = (0, 0.0);
            assert_eq!(pvq_get(queue, 1, &mut offset, &mut value), K_RESULT_OK);
            assert_eq!(offset, 7);
            assert_eq!(value, 1.0);

            (*changes).clear();
            assert_eq!(pc_count(changes as *mut c_void), 0);
            pc_release(changes as *mut c_void);
        }
    }

    #[test]
    fn add_parameter_data_reuses_an_existing_queue() {
        unsafe {
            let changes = ParamChanges::new();
            let id = 42;
            let (mut first_index, mut second_index) = (-1, -1);
            let first = pc_add(changes as *mut c_void, &id, &mut first_index);
            let second = pc_add(changes as *mut c_void, &id, &mut second_index);
            assert_eq!(first, second);
            assert_eq!(first_index, 0);
            assert_eq!(second_index, 0);
            assert_eq!(pc_count(changes as *mut c_void), 1);
            pc_release(changes as *mut c_void);
        }
    }
}

// ---------------------------------------------------------------- IAttributeList & IMessage

#[derive(Clone)]
pub enum AttrVal {
    Int(i64),
    Float(f64),
    Str(Vec<u16>),
    Bin(Vec<u8>),
}

#[repr(C)]
pub struct IAttributeListVtbl {
    pub base: FUnknownVtbl,
    pub setInt: unsafe extern "system" fn(*mut c_void, *const u8, i64) -> Tresult,
    pub getInt: unsafe extern "system" fn(*mut c_void, *const u8, *mut i64) -> Tresult,
    pub setFloat: unsafe extern "system" fn(*mut c_void, *const u8, f64) -> Tresult,
    pub getFloat: unsafe extern "system" fn(*mut c_void, *const u8, *mut f64) -> Tresult,
    pub setString: unsafe extern "system" fn(*mut c_void, *const u8, *const u16) -> Tresult,
    pub getString: unsafe extern "system" fn(*mut c_void, *const u8, *mut u16, u32) -> Tresult,
    pub setBinary: unsafe extern "system" fn(*mut c_void, *const u8, *const c_void, u32) -> Tresult,
    pub getBinary: unsafe extern "system" fn(*mut c_void, *const u8, *mut *const c_void, *mut u32) -> Tresult,
}

pub const IID_IATTRIBUTE_LIST: TUID = uid(0x1E5F0AEB, 0xCC7F4533, 0xA2544011, 0x38AD5EE4);
pub const IID_IMESSAGE: TUID = uid(0x936F033B, 0xC6C047DB, 0xBB0882F8, 0x13C1E613);

#[repr(C)]
pub struct AttributeList {
    hdr: Header,
    map: Mutex<HashMap<String, AttrVal>>,
}

unsafe fn attr_key(id: *const u8) -> String {
    let mut len = 0;
    while *id.add(len) != 0 { len += 1; }
    String::from_utf8_lossy(std::slice::from_raw_parts(id, len)).into_owned()
}

static ATTRIBUTE_LIST_VTBL: IAttributeListVtbl = IAttributeListVtbl {
    base: FUnknownVtbl { queryInterface: al_qi, addRef: add_ref_impl, release: al_release },
    setInt: al_set_int, getInt: al_get_int, setFloat: al_set_float, getFloat: al_get_float,
    setString: al_set_str, getString: al_get_str, setBinary: al_set_bin, getBinary: al_get_bin,
};

release_impl!(al_release, AttributeList);

unsafe extern "system" fn al_qi(this: *mut c_void, iid: *const TUID, out: *mut *mut c_void) -> Tresult {
    if iid_eq(iid, &IID_FUNKNOWN) || iid_eq(iid, &IID_IATTRIBUTE_LIST) {
        add_ref_impl(this); *out = this; K_RESULT_OK
    } else { *out = std::ptr::null_mut(); K_NO_INTERFACE }
}
unsafe extern "system" fn al_set_int(this: *mut c_void, id: *const u8, v: i64) -> Tresult {
    (*(this as *mut AttributeList)).map.lock().unwrap().insert(attr_key(id), AttrVal::Int(v));
    K_RESULT_OK
}
unsafe extern "system" fn al_get_int(this: *mut c_void, id: *const u8, v: *mut i64) -> Tresult {
    match (*(this as *mut AttributeList)).map.lock().unwrap().get(&attr_key(id)) {
        Some(AttrVal::Int(x)) => { *v = *x; K_RESULT_OK }
        _ => K_RESULT_FALSE,
    }
}
unsafe extern "system" fn al_set_float(this: *mut c_void, id: *const u8, v: f64) -> Tresult {
    (*(this as *mut AttributeList)).map.lock().unwrap().insert(attr_key(id), AttrVal::Float(v));
    K_RESULT_OK
}
unsafe extern "system" fn al_get_float(this: *mut c_void, id: *const u8, v: *mut f64) -> Tresult {
    match (*(this as *mut AttributeList)).map.lock().unwrap().get(&attr_key(id)) {
        Some(AttrVal::Float(x)) => { *v = *x; K_RESULT_OK }
        _ => K_RESULT_FALSE,
    }
}
unsafe extern "system" fn al_set_str(this: *mut c_void, id: *const u8, s: *const u16) -> Tresult {
    let mut len = 0;
    while *s.add(len) != 0 { len += 1; }
    let v = std::slice::from_raw_parts(s, len + 1).to_vec();
    (*(this as *mut AttributeList)).map.lock().unwrap().insert(attr_key(id), AttrVal::Str(v));
    K_RESULT_OK
}
unsafe extern "system" fn al_get_str(this: *mut c_void, id: *const u8, s: *mut u16, size_bytes: u32) -> Tresult {
    match (*(this as *mut AttributeList)).map.lock().unwrap().get(&attr_key(id)) {
        Some(AttrVal::Str(x)) => {
            let n = (size_bytes as usize / 2).min(x.len());
            std::ptr::copy_nonoverlapping(x.as_ptr(), s, n);
            K_RESULT_OK
        }
        _ => K_RESULT_FALSE,
    }
}
unsafe extern "system" fn al_set_bin(this: *mut c_void, id: *const u8, data: *const c_void, size: u32) -> Tresult {
    let v = std::slice::from_raw_parts(data as *const u8, size as usize).to_vec();
    (*(this as *mut AttributeList)).map.lock().unwrap().insert(attr_key(id), AttrVal::Bin(v));
    K_RESULT_OK
}
unsafe extern "system" fn al_get_bin(this: *mut c_void, id: *const u8, data: *mut *const c_void, size: *mut u32) -> Tresult {
    let al = &*(this as *mut AttributeList);
    let map = al.map.lock().unwrap();
    match map.get(&attr_key(id)) {
        Some(AttrVal::Bin(x)) => {
            // pointer must stay valid while the message lives; leak into the map entry
            *data = x.as_ptr() as *const c_void;
            *size = x.len() as u32;
            K_RESULT_OK
        }
        _ => K_RESULT_FALSE,
    }
}

impl AttributeList {
    pub fn new() -> *mut AttributeList {
        Box::into_raw(Box::new(AttributeList {
            hdr: Header { vtbl: &ATTRIBUTE_LIST_VTBL as *const _ as *const c_void, refs: AtomicU32::new(1) },
            map: Mutex::new(HashMap::new()),
        }))
    }
}

#[repr(C)]
pub struct IMessageVtbl {
    pub base: FUnknownVtbl,
    pub getMessageID: unsafe extern "system" fn(*mut c_void) -> *const u8,
    pub setMessageID: unsafe extern "system" fn(*mut c_void, *const u8),
    pub getAttributes: unsafe extern "system" fn(*mut c_void) -> *mut c_void,
}

#[repr(C)]
pub struct Message {
    hdr: Header,
    id: Mutex<Vec<u8>>, // NUL-terminated
    attrs: *mut AttributeList,
}

static MESSAGE_VTBL: IMessageVtbl = IMessageVtbl {
    base: FUnknownVtbl { queryInterface: msg_qi, addRef: add_ref_impl, release: msg_release },
    getMessageID: msg_get_id, setMessageID: msg_set_id, getAttributes: msg_attrs,
};

unsafe extern "system" fn msg_release(this: *mut c_void) -> u32 {
    let h = &*(this as *mut Header);
    let n = h.refs.fetch_sub(1, Ordering::AcqRel) - 1;
    if n == 0 {
        let m = Box::from_raw(this as *mut Message);
        al_release(m.attrs as *mut c_void);
    }
    n
}

unsafe extern "system" fn msg_qi(this: *mut c_void, iid: *const TUID, out: *mut *mut c_void) -> Tresult {
    if iid_eq(iid, &IID_FUNKNOWN) || iid_eq(iid, &IID_IMESSAGE) {
        add_ref_impl(this); *out = this; K_RESULT_OK
    } else { *out = std::ptr::null_mut(); K_NO_INTERFACE }
}
unsafe extern "system" fn msg_get_id(this: *mut c_void) -> *const u8 {
    let m = &*(this as *mut Message);
    let g = m.id.lock().unwrap();
    g.as_ptr() // valid while message lives (only replaced under lock; plugins use synchronously)
}
unsafe extern "system" fn msg_set_id(this: *mut c_void, id: *const u8) {
    let m = &*(this as *mut Message);
    let mut v = Vec::new();
    if !id.is_null() {
        let mut i = 0;
        while *id.add(i) != 0 { v.push(*id.add(i)); i += 1; }
    }
    v.push(0);
    *m.id.lock().unwrap() = v;
}
unsafe extern "system" fn msg_attrs(this: *mut c_void) -> *mut c_void {
    let m = &*(this as *mut Message);
    add_ref_impl(m.attrs as *mut c_void);
    m.attrs as *mut c_void
}

impl Message {
    pub fn new() -> *mut Message {
        Box::into_raw(Box::new(Message {
            hdr: Header { vtbl: &MESSAGE_VTBL as *const _ as *const c_void, refs: AtomicU32::new(1) },
            id: Mutex::new(vec![0]),
            attrs: AttributeList::new(),
        }))
    }
}

// ---------------------------------------------------------------- IHostApplication

#[repr(C)]
pub struct IHostApplicationVtbl {
    pub base: FUnknownVtbl,
    pub getName: unsafe extern "system" fn(*mut c_void, *mut u16) -> Tresult,
    pub createInstance: unsafe extern "system" fn(*mut c_void, *mut TUID, *mut TUID, *mut *mut c_void) -> Tresult,
}

#[repr(C)]
pub struct HostApplication {
    hdr: Header,
}

static HOST_APP_VTBL: IHostApplicationVtbl = IHostApplicationVtbl {
    base: FUnknownVtbl { queryInterface: ha_qi, addRef: add_ref_impl, release: ha_release },
    getName: ha_name, createInstance: ha_create,
};

release_impl!(ha_release, HostApplication);

unsafe extern "system" fn ha_qi(this: *mut c_void, iid: *const TUID, out: *mut *mut c_void) -> Tresult {
    if iid_eq(iid, &IID_FUNKNOWN) || iid_eq(iid, &IID_IHOST_APPLICATION) {
        add_ref_impl(this); *out = this; K_RESULT_OK
    } else { *out = std::ptr::null_mut(); K_NO_INTERFACE }
}
unsafe extern "system" fn ha_name(_this: *mut c_void, name: *mut u16) -> Tresult {
    let s = "WaveDAW Bridge";
    for (i, c) in s.encode_utf16().enumerate().take(127) { *name.add(i) = c; }
    *name.add(s.len().min(127)) = 0;
    K_RESULT_OK
}
unsafe extern "system" fn ha_create(_this: *mut c_void, cid: *mut TUID, iid: *mut TUID, out: *mut *mut c_void) -> Tresult {
    if iid_eq(cid as *const TUID, &IID_IMESSAGE) && iid_eq(iid as *const TUID, &IID_IMESSAGE) {
        *out = Message::new() as *mut c_void;
        return K_RESULT_OK;
    }
    if iid_eq(cid as *const TUID, &IID_IATTRIBUTE_LIST) && iid_eq(iid as *const TUID, &IID_IATTRIBUTE_LIST) {
        *out = AttributeList::new() as *mut c_void;
        return K_RESULT_OK;
    }
    *out = std::ptr::null_mut();
    K_NO_INTERFACE
}

impl HostApplication {
    pub fn new() -> *mut HostApplication {
        Box::into_raw(Box::new(HostApplication {
            hdr: Header { vtbl: &HOST_APP_VTBL as *const _ as *const c_void, refs: AtomicU32::new(1) },
        }))
    }
}

// ---------------------------------------------------------------- IPlugFrame

#[repr(C)]
pub struct IPlugFrameVtbl {
    pub base: FUnknownVtbl,
    pub resizeView: unsafe extern "system" fn(*mut c_void, *mut c_void, *mut ViewRect) -> Tresult,
}

#[repr(C)]
pub struct PlugFrame {
    hdr: Header,
    pub hwnd: Mutex<isize>,
}

static PLUG_FRAME_VTBL: IPlugFrameVtbl = IPlugFrameVtbl {
    base: FUnknownVtbl { queryInterface: pf_qi, addRef: add_ref_impl, release: pf_release },
    resizeView: pf_resize,
};

release_impl!(pf_release, PlugFrame);

unsafe extern "system" fn pf_qi(this: *mut c_void, iid: *const TUID, out: *mut *mut c_void) -> Tresult {
    if iid_eq(iid, &IID_FUNKNOWN) || iid_eq(iid, &IID_IPLUG_FRAME) {
        add_ref_impl(this); *out = this; K_RESULT_OK
    } else { *out = std::ptr::null_mut(); K_NO_INTERFACE }
}

unsafe extern "system" fn pf_resize(this: *mut c_void, view: *mut c_void, rect: *mut ViewRect) -> Tresult {
    use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowPos, SWP_NOMOVE, SWP_NOZORDER, AdjustWindowRect, WS_OVERLAPPEDWINDOW};
    use windows_sys::Win32::Foundation::RECT;
    let f = &*(this as *mut PlugFrame);
    let hwnd = *f.hwnd.lock().unwrap();
    if hwnd != 0 && !rect.is_null() {
        let r = &*rect;
        let mut wr = RECT { left: 0, top: 0, right: r.right - r.left, bottom: r.bottom - r.top };
        AdjustWindowRect(&mut wr, WS_OVERLAPPEDWINDOW, 0);
        SetWindowPos(hwnd as _, std::ptr::null_mut(), 0, 0, wr.right - wr.left, wr.bottom - wr.top, SWP_NOMOVE | SWP_NOZORDER);
        // notify the view of its new size
        let v = Com(view);
        (v.vtbl::<IPlugViewVtbl>().onSize)(view, rect);
    }
    K_RESULT_OK
}

impl PlugFrame {
    pub fn new() -> *mut PlugFrame {
        Box::into_raw(Box::new(PlugFrame {
            hdr: Header { vtbl: &PLUG_FRAME_VTBL as *const _ as *const c_void, refs: AtomicU32::new(1) },
            hwnd: Mutex::new(0),
        }))
    }
}
