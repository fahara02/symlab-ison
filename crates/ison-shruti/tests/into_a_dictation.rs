#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    unused_results,
    clippy::field_reassign_with_default,
    reason = "a test: a failed step should stop it loudly"
)]
//! Ison's frames, cut into parts, are taken by a real Shruti dictation: every command is
//! taken, each cut part is asked to be heard with exactly its sound, and nothing is missing.

use ison_core::{Block, Capture, Frame, Settings};
use ison_shruti::{Cutting, EnergyDetector, PartSettings, Parts};
use shruti_core::{
    Answer, Command, Dictation, EventKind, FieldDraft, LanguageDraft, RecogniserDraft, Script,
    SettingsDraft, TimeMs, Wish,
};

fn dictation() -> Dictation {
    let mut draft = SettingsDraft::default();
    draft.language = "en".to_owned();
    draft.languages = vec![LanguageDraft::new("en", &[Script::Latin])];
    draft.recognisers = vec![RecogniserDraft::new("cloud")];
    draft.layout.fields = vec![FieldDraft::plain("notes")];
    draft.live_words = false;
    let settings = shruti_core::Settings::check(&draft).expect("valid settings");
    Dictation::start(settings, TimeMs(0)).0
}

/// 48 kHz input: `voice` seconds of a loud tone, then `quiet` seconds of near silence, repeated.
fn frames(pattern: &[(f64, bool)]) -> Vec<Frame> {
    let mut capture = Capture::new(Settings::new(48_000)).unwrap();
    let mut all = Vec::new();
    let mut offset = 0_u64;
    for (seconds, loud) in pattern {
        let count = (seconds * 48_000.0) as usize;
        let amplitude = if *loud { 0.3 } else { 0.0005 };
        let input: Vec<f32> = (0..count)
            .map(|n| (amplitude * (n as f64 * 0.06).sin()) as f32)
            .collect();
        for block in input.chunks(480) {
            let mut made = Vec::new();
            capture
                .push(
                    Block {
                        samples: block,
                        offset,
                        at_ms: 0.0,
                    },
                    &mut |f| made.push(f),
                )
                .unwrap();
            offset += block.len() as u64;
            for frame in made {
                let mut kept = frame.clone();
                kept.pcm = frame.sound().to_vec().into_boxed_slice();
                capture.give_back(frame.pcm).unwrap();
                all.push(kept);
            }
        }
    }
    capture.stop(&mut |f| all.push(f)).unwrap();
    all
}

fn run(dictation: &mut Dictation, commands: &[Command]) -> Vec<(u32, usize)> {
    let mut heard = Vec::new();
    for (n, command) in commands.iter().enumerate() {
        let step = dictation.step(TimeMs(n as u64), command);
        assert!(
            matches!(step.answer, Answer::Taken),
            "{command:?}: {:?}",
            step.answer
        );
        for wish in step.wishes {
            if let Wish::Hear(hear) = wish {
                heard.push((hear.part.0, hear.sound.samples().len()));
            }
        }
        let missing = step
            .events
            .iter()
            .any(|event| matches!(event.kind, EventKind::Missing(_)));
        assert!(!missing, "no sound is missing");
    }
    heard
}

#[test]
fn host_cuts_reach_the_dictation_as_whole_parts() {
    let frames = frames(&[(1.0, true), (1.0, true)]);
    let mut parts = Parts::new(PartSettings::default());
    let mut commands = Vec::new();
    for (n, frame) in frames.iter().enumerate() {
        if n == 50 {
            parts.cut(true, &mut commands); // the host's boundary at one second
        }
        parts.frame(frame, &mut commands);
    }
    parts.cut(true, &mut commands);
    let heard = run(&mut dictation(), &commands);
    assert_eq!(heard, vec![(0, 16_000), (1, 16_000)]);
}

#[test]
fn silence_cuts_parts_with_the_sound_before_the_voice() {
    let frames = frames(&[
        (0.5, false),
        (1.0, true),
        (1.0, false),
        (0.6, true),
        (1.0, false),
    ]);
    let mut parts = Parts::new(PartSettings {
        cutting: Cutting::AtSilence {
            detector: Box::new(EnergyDetector::default()),
            silence_ms: 600,
            before_ms: 200,
        },
        ..PartSettings::default()
    });
    let mut commands = Vec::new();
    for frame in &frames {
        parts.frame(frame, &mut commands);
    }
    let heard = run(&mut dictation(), &commands);
    assert_eq!(heard.len(), 2, "{heard:?}");
    // Each part: 200 ms before, the voice, and 600 ms of silence that ended it (±1 frame of
    // the resampler's edge).
    for ((_, samples), voice) in heard.iter().zip([16_000, 9_600]) {
        let expected = 3_200 + voice + 9_600;
        assert!(
            samples.abs_diff(expected) <= 640,
            "{samples} samples, about {expected} wanted"
        );
    }
}

#[test]
fn a_long_part_is_cut_before_the_dictations_limit() {
    let frames = frames(&[(3.0, true)]);
    let mut parts = Parts::new(PartSettings {
        part_ms_max: 1_000,
        ..PartSettings::default()
    });
    let mut commands = Vec::new();
    for frame in &frames {
        parts.frame(frame, &mut commands);
    }
    parts.cut(true, &mut commands);
    let heard = run(&mut dictation(), &commands);
    assert_eq!(heard, vec![(0, 16_000), (1, 16_000), (2, 16_000)]);
}
