#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    unused_results,
    reason = "a test: a failed step should stop it loudly"
)]
//! The capture's promises, tested from outside.

use ison_core::{Block, Capture, Code, Frame, FrameMs, Settings, pcm16};

fn tone(count: usize) -> Vec<f32> {
    (0..count)
        .map(|n| (0.3 * (n as f64 * 0.05).sin()) as f32)
        .collect()
}

/// Feeds `seconds` of input in blocks of `block`, giving every buffer back; returns the frames.
fn run(rate: u32, seconds: u64, block: usize) -> (Vec<Frame>, u64) {
    let mut capture = Capture::new(Settings::new(rate)).unwrap();
    let input = tone(block);
    let blocks = rate as u64 * seconds / block as u64;
    let mut all = Vec::new();
    for n in 0..blocks {
        let mut frames = Vec::new();
        let at = Block {
            samples: &input,
            offset: n * block as u64,
            at_ms: 0.0,
        };
        capture.push(at, &mut |frame| frames.push(frame)).unwrap();
        for mut frame in frames {
            let pcm = std::mem::take(&mut frame.pcm);
            capture.give_back(pcm).unwrap();
            all.push(frame);
        }
    }
    let total = capture.stop(&mut |frame| all.push(frame)).unwrap();
    (all, total)
}

#[test]
fn thirty_minutes_keep_exact_contiguous_offsets() {
    let (frames, total) = run(48_000, 1_800, 480);
    assert_eq!(total, 1_800 * 16_000);
    let mut expected = 0;
    for (n, frame) in frames.iter().enumerate() {
        assert_eq!(frame.sequence, n as u64);
        assert_eq!(frame.sample_offset, expected, "frame {n}");
        assert_eq!(frame.partial, frame.samples < 320);
        expected += frame.samples as u64;
    }
    assert_eq!(expected, total);
    assert!(
        frames.iter().rev().skip(1).all(|frame| !frame.partial),
        "only the last may be partial"
    );
}

#[test]
fn a_16_khz_input_passes_through_unchanged() {
    let mut capture = Capture::new(Settings::new(16_000)).unwrap();
    let input: Vec<f32> = (0..1_000).map(|n| (n as f32 / 1_000.0) - 0.5).collect();
    let mut sound = Vec::new();
    let mut frames = Vec::new();
    capture
        .push(
            Block {
                samples: &input,
                offset: 0,
                at_ms: 0.0,
            },
            &mut |f| frames.push(f),
        )
        .unwrap();
    capture.stop(&mut |f| frames.push(f)).unwrap();
    for frame in &frames {
        sound.extend_from_slice(frame.sound());
    }
    let expected: Vec<i16> = input.iter().copied().map(pcm16).collect();
    assert_eq!(sound, expected);
    assert_eq!(frames.last().unwrap().samples, 1_000 - 3 * 320);
    assert!(frames.last().unwrap().partial);
}

#[test]
fn a_gap_in_the_input_ends_the_capture_naming_the_sample() {
    let mut capture = Capture::new(Settings::new(16_000)).unwrap();
    let block = vec![0.0_f32; 640];
    let mut frames = Vec::new();
    capture
        .push(
            Block {
                samples: &block,
                offset: 0,
                at_ms: 0.0,
            },
            &mut |f| frames.push(f),
        )
        .unwrap();
    let gap = capture
        .push(
            Block {
                samples: &block,
                offset: 700,
                at_ms: 0.0,
            },
            &mut |f| frames.push(f),
        )
        .unwrap_err();
    assert_eq!(gap.code, Code::InputGap);
    assert_eq!(gap.sample_offset, Some(640));
    assert!(capture.has_ended());
    let after = capture.push(
        Block {
            samples: &block,
            offset: 640,
            at_ms: 0.0,
        },
        &mut |_| {},
    );
    assert_eq!(after.unwrap_err().code, Code::Closed);
}

#[test]
fn a_sink_that_keeps_every_buffer_ends_the_capture_never_drops_sound() {
    let mut settings = Settings::new(16_000);
    settings.frame_ms = FrameMs::Ten;
    settings.buffer_ms = 30; // three frames
    let mut capture = Capture::new(settings).unwrap();
    let block = vec![0.1_f32; 160];
    let mut kept = Vec::new();
    let mut failure = None;
    for n in 0..10_u64 {
        let at = Block {
            samples: &block,
            offset: n * 160,
            at_ms: 0.0,
        };
        if let Err(error) = capture.push(at, &mut |f| kept.push(f)) {
            failure = Some(error);
            break;
        }
    }
    let failure = failure.expect("the pool ran out");
    assert_eq!(failure.code, Code::BufferExhausted);
    assert_eq!(
        failure.sample_offset,
        Some(3 * 160),
        "the first sample that had no buffer"
    );
    assert_eq!(kept.len(), 3);
    assert_eq!(kept.last().unwrap().buffered, 3);
}

#[test]
fn a_stranger_buffer_given_back_ends_the_capture_as_protocol() {
    let mut capture = Capture::new(Settings::new(16_000)).unwrap();
    let wrong = capture
        .give_back(vec![0_i16; 10].into_boxed_slice())
        .unwrap_err();
    assert_eq!(wrong.code, Code::Protocol);
    assert!(capture.has_ended());
}

#[test]
fn stop_twice_gives_the_same_total_and_block_clocks_reach_the_frames() {
    let mut capture = Capture::new(Settings::new(16_000)).unwrap();
    let block = vec![0.0_f32; 320];
    let mut frames = Vec::new();
    capture
        .push(
            Block {
                samples: &block,
                offset: 0,
                at_ms: 1_000.0,
            },
            &mut |f| frames.push(f),
        )
        .unwrap();
    capture.give_back(frames.remove(0).pcm).unwrap();
    capture
        .push(
            Block {
                samples: &block,
                offset: 320,
                at_ms: 1_020.0,
            },
            &mut |f| frames.push(f),
        )
        .unwrap();
    assert!((frames[0].first_sample_at_ms - 1_020.0).abs() < 1e-9);
    assert_eq!(capture.stop(&mut |_| {}).unwrap(), 640);
    assert_eq!(capture.stop(&mut |_| {}).unwrap(), 640);
}
