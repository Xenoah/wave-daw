// Integration tests against plugins actually installed on this machine.
// They are skipped (pass trivially) when the plugin files are absent, so CI
// on machines without plugins stays green.

use std::path::Path;

#[path = "../src/vst3.rs"]
mod vst3;
#[path = "../src/hostobj.rs"]
mod hostobj;
#[path = "../src/host.rs"]
mod host;
#[path = "../src/ara.rs"]
mod ara;

const VITAL: &str = r"C:\Program Files\Common Files\VST3\Vital.vst3";
const TH3: &str = r"C:\Program Files\Common Files\VST3\Overloud\TH3-64.vst3";
const MELODYNE: &str = r"C:\Program Files\Common Files\VST3\Celemony\Melodyne\Melodyne.vst3";

fn rms(v: &[f32]) -> f32 {
    (v.iter().map(|x| x * x).sum::<f32>() / v.len().max(1) as f32).sqrt()
}

fn find_class(path: &str) -> Option<host::PluginInfo> {
    let all = host::scan_plugins();
    all.into_iter().find(|p| p.path.eq_ignore_ascii_case(path))
}

#[test]
fn scan_finds_installed_plugins() {
    let list = host::scan_plugins();
    println!("found {} plugin classes:", list.len());
    for p in &list {
        println!("  {} | {} | inst={} ara={}", p.name, p.vendor, p.is_instrument, p.has_ara);
    }
    if Path::new(VITAL).exists() {
        assert!(list.iter().any(|p| p.name.to_lowercase().contains("vital")), "Vital should be found");
    }
    if Path::new(MELODYNE).exists() {
        assert!(list.iter().any(|p| p.has_ara), "Melodyne should report ARA support");
    }
}

#[test]
fn vital_renders_notes() {
    if !Path::new(VITAL).exists() { eprintln!("Vital not installed — skipped"); return; }
    let info = find_class(VITAL).expect("Vital class");
    assert!(info.is_instrument);
    let mut inst = host::PluginInstance::new(Path::new(&info.path), &info.cid, 48000.0, 512).expect("instance");
    let silence = vec![0.0f32; 512];
    // note on at block 0, then render 40 blocks (~0.43s)
    let mut energy = 0.0f32;
    unsafe {
        let (_, _) = inst.process(&silence, &silence, &[(0, 1, 60, 100)], true, 0.0);
        for i in 1..40 {
            let (l, _r) = inst.process(&silence, &silence, &[], true, (i * 512) as f64);
            energy += rms(&l);
        }
    }
    println!("vital note energy: {energy}");
    assert!(energy > 0.01, "Vital should produce sound for a held note, got {energy}");

    // note off -> tail decays to (near) silence
    unsafe {
        let _ = inst.process(&silence, &silence, &[(0, 0, 60, 0)], true, 0.0);
        let mut last = 0.0;
        for i in 0..200 {
            let (l, _r) = inst.process(&silence, &silence, &[], true, (i * 512) as f64);
            last = rms(&l);
        }
        println!("vital tail rms after release: {last}");
        assert!(last < 0.05, "note should decay after note-off");
    }
}

#[test]
fn vital_state_roundtrip() {
    if !Path::new(VITAL).exists() { eprintln!("Vital not installed — skipped"); return; }
    let info = find_class(VITAL).expect("Vital class");
    let inst = host::PluginInstance::new(Path::new(&info.path), &info.cid, 48000.0, 512).expect("instance");
    unsafe {
        let state = inst.get_state().expect("get_state");
        println!("vital state size: {} bytes", state.len());
        assert!(state.len() > 64, "state should be non-trivial");
        inst.set_state(&state).expect("set_state");
        let state2 = inst.get_state().expect("get_state 2");
        assert!(!state2.is_empty());
    }
}

#[test]
fn vital_lists_and_accepts_parameter_changes() {
    if !Path::new(VITAL).exists() { eprintln!("Vital not installed — skipped"); return; }
    let info = find_class(VITAL).expect("Vital class");
    let mut inst = host::PluginInstance::new(Path::new(&info.path), &info.cid, 48000.0, 512).expect("instance");
    unsafe {
        let parameters = inst.get_parameters().expect("get parameters");
        assert!(!parameters.is_empty(), "Vital should expose automatable parameters");
        let parameter = &parameters[0];
        assert!(!parameter.title.is_empty(), "parameter title should be decoded from UTF-16");
        let silence = vec![0.0f32; 512];
        let (left, right) = inst.process_with_params(
            &silence,
            &silence,
            &[],
            &[(parameter.id, 127, parameter.default_normalized)],
            false,
            0.0,
        );
        assert_eq!(left.len(), 512);
        assert_eq!(right.len(), 512);
    }
}

#[test]
fn th3_processes_audio() {
    if !Path::new(TH3).exists() { eprintln!("TH3 not installed — skipped"); return; }
    let info = find_class(TH3).expect("TH3 class");
    let mut inst = host::PluginInstance::new(Path::new(&info.path), &info.cid, 48000.0, 512).expect("instance");
    // feed a sine, expect processed output with energy (amp sim distorts, but passes signal)
    let sine: Vec<f32> = (0..512).map(|i| (i as f32 * 0.05).sin() * 0.5).collect();
    let mut energy = 0.0;
    let mut diff = 0.0f32;
    unsafe {
        for i in 0..40 {
            let (l, _r) = inst.process(&sine, &sine, &[], true, (i * 512) as f64);
            energy += rms(&l);
            for (a, b) in l.iter().zip(sine.iter()) { diff += (a - b).abs(); }
        }
    }
    println!("th3 energy: {energy}, diff-from-input: {diff}");
    assert!(energy > 0.01, "TH3 should output audio");
}

#[test]
fn vital_then_th3_processes_as_a_serial_chain() {
    if !Path::new(VITAL).exists() || !Path::new(TH3).exists() {
        eprintln!("Vital or TH3 not installed — skipped");
        return;
    }
    let vital_info = find_class(VITAL).expect("Vital class");
    let th3_info = find_class(TH3).expect("TH3 class");
    let mut vital = host::PluginInstance::new(Path::new(&vital_info.path), &vital_info.cid, 48000.0, 512).expect("Vital instance");
    let mut th3 = host::PluginInstance::new(Path::new(&th3_info.path), &th3_info.cid, 48000.0, 512).expect("TH3 instance");
    let silence = vec![0.0f32; 512];
    let mut output_energy = 0.0f32;
    let mut changed = 0.0f32;
    unsafe {
        for block in 0..48 {
            let midi = if block == 0 { &[(0, 1, 60, 100)][..] } else { &[][..] };
            let (synth_l, synth_r) = vital.process(&silence, &silence, midi, true, (block * 512) as f64);
            let (chain_l, _chain_r) = th3.process(&synth_l, &synth_r, &[], true, (block * 512) as f64);
            output_energy += rms(&chain_l);
            changed += chain_l.iter().zip(synth_l.iter()).map(|(a, b)| (a - b).abs()).sum::<f32>();
        }
    }
    println!("Vital → TH3 energy: {output_energy}, changed samples: {changed}");
    assert!(output_energy > 0.01, "serial chain should produce audio");
    assert!(changed > 0.01, "TH3 should alter Vital's output in the serial chain");
}

#[test]
fn melodyne_ara_full_cycle() {
    if !Path::new(MELODYNE).exists() { eprintln!("Melodyne not installed — skipped"); return; }
    let info = find_class(MELODYNE).expect("Melodyne class");
    assert!(info.has_ara, "Melodyne must report ARA");
    unsafe {
        let mut doc = ara::AraDoc::new(Path::new(&info.path), &info.cid, 48000.0, 512).expect("ARA doc");
        println!("ARA factory bound OK");

        // 1 second 220Hz sine as audio source
        let sr = 48000.0;
        let frames = 48000usize;
        let mono: Vec<f32> = (0..frames).map(|i| (2.0 * std::f32::consts::PI * 220.0 * i as f32 / sr as f32).sin() * 0.5).collect();
        doc.add_source("test-src", "sine220", sr, vec![mono.clone(), mono]).expect("add source");
        println!("audio source added");

        doc.place_region("test-src", 0.0, 1.0, 0.0).expect("place region");
        println!("playback region placed");

        // wait for analysis (licensed Melodyne analyzes; unlicensed may not)
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        while doc.analysis_incomplete("test-src") && std::time::Instant::now() < deadline {
            doc.tick();
            host::pump_messages();
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        doc.tick();

        let licensed = doc.is_licensed();
        println!("melodyne licensed for analysis: {licensed:?}");

        // render through the ARA playback renderer
        let silence = vec![0.0f32; 512];
        let mut energy = 0.0;
        {
            let inst = doc.instance.as_mut().unwrap();
            for i in 0..40 {
                let (l, _r) = inst.process(&silence, &silence, &[], true, (i * 512) as f64);
                energy += rms(&l);
            }
        }
        println!("ARA playback energy over 40 blocks: {energy}");
        // an unactivated Melodyne installation renders silence by design
        if licensed == Some(true) {
            assert!(energy > 0.01, "ARA playback should render the region audio, got {energy}");
        }

        // prove the audio-access path really ran (Melodyne read our samples)
        let reads = ara::READ_CALLS.load(std::sync::atomic::Ordering::Relaxed);
        println!("plugin audio read callbacks: {reads}");
        assert!(reads > 0, "Melodyne must have read audio through the host callbacks");

        // content reading (notes) — requires analysis capability/license
        match doc.read_notes("test-src") {
            Ok(notes) => {
                println!("analyzed notes: {:?}", notes);
                if !notes.is_empty() {
                    // 220Hz = A3 = MIDI 57
                    assert!(notes.iter().any(|(_, _, p)| (*p - 57).abs() <= 1), "expected ~A3 note");
                }
            }
            Err(e) => println!("note reading unavailable: {e}"),
        }

        // archive round trip
        let blob = doc.archive().expect("archive");
        println!("ARA archive size: {} bytes", blob.len());
        assert!(blob.len() > 8);
        doc.restore(&blob).expect("restore");
        println!("ARA archive restored OK");

        ara::destroy_ara_doc(doc);
        println!("ARA teardown OK");
    }
}
