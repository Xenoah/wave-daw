// Staged debug for Melodyne ARA bring-up. eprintln! flushes immediately.

use std::path::Path;

#[path = "../src/vst3.rs"]
mod vst3;
#[path = "../src/hostobj.rs"]
mod hostobj;
#[path = "../src/host.rs"]
mod host;
#[path = "../src/ara.rs"]
mod ara;

use vst3::*;

const MELODYNE: &str = r"C:\Program Files\Common Files\VST3\Celemony\Melodyne\Melodyne.vst3";

#[test]
fn staged() {
    if !Path::new(MELODYNE).exists() { return; }
    unsafe {
        windows_sys::Win32::System::Ole::OleInitialize(std::ptr::null_mut());
        eprintln!("[1] loading module");
        let module = host::Module::load(Path::new(MELODYNE)).expect("load");
        let f = module.factory;
        let fvt = f.vtbl::<IPluginFactoryVtbl>();
        let n = (fvt.countClasses)(f.0);
        eprintln!("[2] {} classes", n);
        let mut effect_cid = None;
        let mut ara_cid = None;
        for i in 0..n {
            let mut ci: PClassInfo = std::mem::zeroed();
            (fvt.getClassInfo)(f.0, i, &mut ci);
            let cat = cstr_to_string(&ci.category);
            let name = cstr_to_string(&ci.name);
            eprintln!("    class {i}: cat='{cat}' name='{name}'");
            if cat == "Audio Module Class" { effect_cid = Some(ci.cid); }
            if cat.contains("ARA Main Factory") { ara_cid = Some(ci.cid); }
        }
        let effect_cid = effect_cid.expect("effect class");
        let ara_cid = ara_cid.expect("ara class");

        eprintln!("[3] creating IMainFactory");
        let mut obj: *mut std::ffi::c_void = std::ptr::null_mut();
        let r = (fvt.createInstance)(f.0, ara_cid.as_ptr(), IID_ARA_IMAIN_FACTORY.as_ptr(), &mut obj);
        eprintln!("    r={r:#x} obj={obj:?}");
        assert!(r == K_RESULT_OK && !obj.is_null());
        let main_factory = Com(obj);

        eprintln!("[4] getFactory");
        let fac_ptr = (main_factory.vtbl::<IMainFactoryVtbl>().getFactory)(main_factory.0) as *const ara::ARAFactory;
        assert!(!fac_ptr.is_null());
        let fac = &*fac_ptr;
        let (ss, lo, hi) = (fac.structSize, fac.lowestSupportedApiGeneration, fac.highestSupportedApiGeneration);
        let (nan, tf, chunks) = (fac.analyzeableContentTypesCount, fac.supportedPlaybackTransformationFlags, fac.supportsStoringAudioFileChunks);
        eprintln!("    structSize={ss} lowest={lo} highest={hi}");
        eprintln!("    factoryID={:?}", std::ffi::CStr::from_ptr(fac.factoryID));
        eprintln!("    name={:?} vendor={:?}", std::ffi::CStr::from_ptr(fac.plugInName), std::ffi::CStr::from_ptr(fac.manufacturerName));
        eprintln!("    archiveID={:?}", std::ffi::CStr::from_ptr(fac.documentArchiveID));
        eprintln!("    analyzeable={nan} transforms={tf:#x} chunks={chunks}");

        eprintln!("[5] initializeARA (gen within [{lo}, {hi}])");
        let gen = ara::GEN_2_0_FINAL.clamp(lo, hi);
        static mut ASSERT_SLOT: *mut std::ffi::c_void = std::ptr::null_mut();
        let cfg = ara::ARAInterfaceConfiguration {
            structSize: std::mem::size_of::<ara::ARAInterfaceConfiguration>(),
            desiredApiGeneration: gen,
            assertFunctionAddress: std::ptr::addr_of_mut!(ASSERT_SLOT),
        };
        (fac.initializeARAWithConfiguration)(&cfg);
        eprintln!("[6] ARA initialized, creating VST3 instance (unactivated)");

        let inst = host::PluginInstance::new_with_options(Path::new(MELODYNE), &effect_cid, 48000.0, 512, false).expect("instance");
        eprintln!("[7] VST3 instance ok, creating document controller");

        let host_state = Box::new(ara::HostState { analysis_done: std::sync::Mutex::new(std::collections::HashMap::new()) });
        let hs_ref = &*host_state as *const ara::HostState as *mut std::ffi::c_void;
        let host_instance = Box::new(ara::ARADocumentControllerHostInstance {
            structSize: std::mem::size_of::<ara::ARADocumentControllerHostInstance>(),
            audioAccessControllerHostRef: hs_ref,
            audioAccessControllerInterface: ara::audio_access_iface(),
            archivingControllerHostRef: hs_ref,
            archivingControllerInterface: ara::archiving_iface(),
            contentAccessControllerHostRef: std::ptr::null_mut(),
            contentAccessControllerInterface: std::ptr::null(),
            modelUpdateControllerHostRef: hs_ref,
            modelUpdateControllerInterface: ara::model_update_iface(),
            playbackControllerHostRef: hs_ref,
            playbackControllerInterface: ara::playback_iface(),
        });
        let name = std::ffi::CString::new("Debug Doc").unwrap();
        let props = ara::ARADocumentProperties { structSize: std::mem::size_of::<ara::ARADocumentProperties>(), name: name.as_ptr() };
        let dc = (fac.createDocumentControllerWithDocument)(&*host_instance, &props);
        eprintln!("[8] doc controller instance: {dc:?}");
        assert!(!dc.is_null());
        let dref = (*dc).documentControllerRef;
        let diface = (*dc).documentControllerInterface;
        let iface_size = (*diface).structSize;
        eprintln!("    ref={dref:?} iface={diface:?} ifaceSize={iface_size}");

        eprintln!("[9a] vtable sanity: getFactory(dref)");
        let fac2 = ((*diface).getFactory)(dref);
        eprintln!("    getFactory -> {fac2:?} (expected {fac_ptr:?}) match={}", std::ptr::eq(fac2, fac_ptr));
        assert!(std::ptr::eq(fac2, fac_ptr), "vtable misaligned at getFactory!");
        eprintln!("[9b] notifyModelUpdates");
        ((*diface).notifyModelUpdates)(dref);
        eprintln!("[9c] musical context");
        ((*diface).beginEditing)(dref);
        let ctx_name = std::ffi::CString::new("Context").unwrap();
        let ctx_props = ara::ARAMusicalContextProperties {
            structSize: std::mem::size_of::<ara::ARAMusicalContextProperties>(),
            name: ctx_name.as_ptr(), orderIndex: 0, color: std::ptr::null(),
        };
        let ctx = ((*diface).createMusicalContext)(dref, std::ptr::null_mut(), &ctx_props);
        eprintln!("    ctx={ctx:?}");
        eprintln!("[9d] updateMusicalContextProperties (slot check)");
        ((*diface).updateMusicalContextProperties)(dref, ctx, &ctx_props);
        eprintln!("    ok");
        eprintln!("[9e] region sequence");
        let seq_name = std::ffi::CString::new("Track 1").unwrap();
        let seq_props = ara::ARARegionSequenceProperties {
            structSize: std::mem::size_of::<ara::ARARegionSequenceProperties>(),
            name: seq_name.as_ptr(), orderIndex: 0, musicalContextRef: ctx, color: std::ptr::null(),
        };
        let seq = ((*diface).createRegionSequence)(dref, std::ptr::null_mut(), &seq_props);
        eprintln!("    seq={seq:?}");
        ((*diface).endEditing)(dref);

        eprintln!("[10] binding VST3 instance via IPlugInEntryPoint2");
        let entry = inst.component.query(&IID_ARA_IPLUGIN_ENTRY_POINT2).expect("entry point");
        let roles = ara::ROLE_PLAYBACK_RENDERER | ara::ROLE_EDITOR_RENDERER | ara::ROLE_EDITOR_VIEW;
        let ext = (entry.vtbl::<IPlugInEntryPoint2Vtbl>().bindToDocumentControllerWithRoles)(entry.0, dref, roles, roles) as *const ara::ARAPlugInExtensionInstance;
        entry.release();
        eprintln!("    ext={ext:?}");
        assert!(!ext.is_null());
        let (ext_ss, ext_pri) = ((*ext).structSize, (*ext).playbackRendererInterface);
        eprintln!("    ext structSize={ext_ss} renderer={ext_pri:?}");

        eprintln!("[11] activating instance");
        let mut inst = inst;
        inst.activate().expect("activate");
        inst.sync_controller();

        eprintln!("[12] adding audio source (1s sine)");
        let frames = 48000usize;
        let mono: Vec<f32> = (0..frames).map(|i| (2.0 * std::f32::consts::PI * 220.0 * i as f32 / 48000.0).sin() * 0.5).collect();
        let sd = Box::new(ara::SourceData {
            persistent_id: std::ffi::CString::new("dbg-src").unwrap(),
            name: std::ffi::CString::new("sine").unwrap(),
            channels: vec![mono.clone(), mono],
            sample_rate: 48000.0,
            ara_source_ref: std::ptr::null_mut(),
            ara_mod_ref: std::ptr::null_mut(),
        });
        ((*diface).beginEditing)(dref);
        let sprops = ara::ARAAudioSourceProperties {
            structSize: std::mem::size_of::<ara::ARAAudioSourceProperties>(),
            name: sd.name.as_ptr(), persistentID: sd.persistent_id.as_ptr(),
            sampleCount: frames as i64, sampleRate: 48000.0, channelCount: 2, merits64BitSamples: 0,
        };
        let src = ((*diface).createAudioSource)(dref, &*sd as *const ara::SourceData as *mut std::ffi::c_void, &sprops);
        eprintln!("    src={src:?}");
        ((*diface).enableAudioSourceSamplesAccess)(dref, src, 1);
        eprintln!("    samples access enabled");
        let mprops = ara::ARAAudioModificationProperties {
            structSize: std::mem::size_of::<ara::ARAAudioModificationProperties>(),
            name: std::ptr::null(), persistentID: sd.persistent_id.as_ptr(),
        };
        let m = ((*diface).createAudioModification)(dref, src, &*sd as *const ara::SourceData as *mut std::ffi::c_void, &mprops);
        eprintln!("    mod={m:?}");
        ((*diface).endEditing)(dref);

        eprintln!("[13] placing playback region");
        ((*diface).beginEditing)(dref);
        let rprops = ara::ARAPlaybackRegionProperties {
            structSize: std::mem::size_of::<ara::ARAPlaybackRegionProperties>(),
            transformationFlags: 0,
            startInModificationTime: 0.0, durationInModificationTime: 1.0,
            startInPlaybackTime: 0.0, durationInPlaybackTime: 1.0,
            musicalContextRef: ctx, regionSequenceRef: seq,
            name: std::ptr::null(), color: std::ptr::null(),
        };
        let region = ((*diface).createPlaybackRegion)(dref, m, std::ptr::null_mut(), &rprops);
        eprintln!("    region={region:?}");
        ((*diface).endEditing)(dref);
        ((*(*ext).playbackRendererInterface).addPlaybackRegion)((*ext).playbackRendererRef, region);
        eprintln!("    region added to renderer");

        if iface_size >= ara::DCI_SIZE_THROUGH_IS_LICENSED {
            let types_all = [ara::CONTENT_TYPE_NOTES];
            let lic = ((*diface).isLicensedForCapabilities)(dref, 0, 1, types_all.as_ptr(), 0);
            let lic_none = ((*diface).isLicensedForCapabilities)(dref, 0, 0, std::ptr::null(), 0);
            let algos = ((*diface).getProcessingAlgorithmsCount)(dref);
            eprintln!("[13a] license: analysis-capable={lic} base={lic_none} algorithms={algos}");
        }
        eprintln!("[13b] requesting analysis + waiting");
        let types = [ara::CONTENT_TYPE_NOTES];
        ((*diface).requestAudioSourceContentAnalysis)(dref, src, 1, types.as_ptr());
        let t0 = std::time::Instant::now();
        let mut avail;
        loop {
            ((*diface).notifyModelUpdates)(dref);
            host::pump_messages();
            avail = ((*diface).isAudioSourceContentAvailable)(dref, src, ara::CONTENT_TYPE_NOTES);
            let incomplete = ((*diface).isAudioSourceContentAnalysisIncomplete)(dref, src, ara::CONTENT_TYPE_NOTES);
            let reads = ara::READ_CALLS.load(std::sync::atomic::Ordering::Relaxed);
            let creates = ara::READER_CREATES.load(std::sync::atomic::Ordering::Relaxed);
            if avail != 0 || t0.elapsed().as_secs() > 20 {
                eprintln!("    final: avail={avail} incomplete={incomplete} readerCreates={creates} readCalls={reads} after {:?}", t0.elapsed());
                break;
            }
            if t0.elapsed().as_millis() % 2000 < 250 {
                eprintln!("    ... avail={avail} incomplete={incomplete} readerCreates={creates} readCalls={reads}");
            }
            std::thread::sleep(std::time::Duration::from_millis(200));
        }

        eprintln!("[14] rendering blocks (1s)");
        let silence = vec![0.0f32; 512];
        let mut energy = 0.0f32;
        for i in 0..94 {
            let (l, _r) = inst.process(&silence, &silence, &[], true, (i * 512) as f64);
            energy += (l.iter().map(|x| x * x).sum::<f32>() / 512.0).sqrt();
        }
        eprintln!("    energy={energy}");

        if avail != 0 {
            eprintln!("[14b] reading analyzed notes");
            let reader = ((*diface).createAudioSourceContentReader)(dref, src, ara::CONTENT_TYPE_NOTES, std::ptr::null());
            if !reader.is_null() {
                let n = ((*diface).getContentReaderEventCount)(dref, reader);
                eprintln!("    {n} notes:");
                for i in 0..n.min(8) {
                    let p = ((*diface).getContentReaderDataForEvent)(dref, reader, i) as *const ara::ARAContentNote;
                    let note = std::ptr::read_unaligned(p);
                    let (pn, st, du, fr) = (note.pitchNumber, note.startPosition, note.noteDuration, note.frequency);
                    eprintln!("      pitch={pn} start={st:.3} dur={du:.3} freq={fr:.1}");
                }
                ((*diface).destroyContentReader)(dref, reader);
            }
        }

        eprintln!("[15] archive");
        let writer = ara::ArchiveWriterData { data: std::sync::Mutex::new(Vec::new()) };
        let ok = ((*diface).storeObjectsToArchive)(dref, &writer as *const ara::ArchiveWriterData as *mut std::ffi::c_void, std::ptr::null());
        let blob = writer.data.into_inner().unwrap();
        eprintln!("    ok={ok} size={}", blob.len());

        eprintln!("[16] teardown");
        ((*(*ext).playbackRendererInterface).removePlaybackRegion)((*ext).playbackRendererRef, region);
        ((*diface).beginEditing)(dref);
        ((*diface).destroyPlaybackRegion)(dref, region);
        ((*diface).destroyAudioModification)(dref, m);
        ((*diface).enableAudioSourceSamplesAccess)(dref, src, 0);
        ((*diface).destroyAudioSource)(dref, src);
        ((*diface).destroyRegionSequence)(dref, seq);
        ((*diface).destroyMusicalContext)(dref, ctx);
        ((*diface).endEditing)(dref);
        eprintln!("[17] dropping instance");
        drop(inst);
        eprintln!("[18] destroying doc controller");
        ((*diface).destroyDocumentController)(dref);
        eprintln!("[19] uninitializeARA");
        (fac.uninitializeARA)();
        main_factory.release();
        eprintln!("[20] done — energy was {energy}");
        // Unlicensed Melodyne performs no analysis and renders silence; the host
        // side (model graph, audio access, archiving) is still fully exercised.
    }
}
