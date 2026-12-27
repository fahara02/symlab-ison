#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    unused_results,
    reason = "a test: a failed step should stop it loudly"
)]
//! The Rust converter gives the browser package's samples: golden files written by the
//! package's own `StreamingResampler` and `pcm16` (blocks of 441), compared sample by sample.

use ison_core::{Block, Capture, Settings};

fn read_f32(path: &str) -> Vec<f32> {
    std::fs::read(path)
        .unwrap()
        .chunks_exact(4)
        .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        .collect()
}

fn read_i16(path: &str) -> Vec<i16> {
    std::fs::read(path)
        .unwrap()
        .chunks_exact(2)
        .map(|b| i16::from_le_bytes([b[0], b[1]]))
        .collect()
}

#[test]
fn every_rate_gives_the_browser_packages_samples() {
    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures");
    if !std::path::Path::new(dir).is_dir() {
        return; // the published crate leaves the golden files out
    }
    for rate in [8_000, 22_050, 44_100, 48_000, 96_000] {
        let input = read_f32(&format!("{dir}/in-{rate}.f32"));
        let golden = read_i16(&format!("{dir}/out-{rate}.pcm16"));
        let mut capture = Capture::new(Settings::new(rate)).unwrap();
        let mut sound = Vec::new();
        let mut offset = 0;
        for block in input.chunks(441) {
            let mut frames = Vec::new();
            capture
                .push(
                    Block {
                        samples: block,
                        offset,
                        at_ms: 0.0,
                    },
                    &mut |f| frames.push(f),
                )
                .unwrap();
            offset += block.len() as u64;
            for frame in frames {
                sound.extend_from_slice(frame.sound());
                capture.give_back(frame.pcm).unwrap();
            }
        }
        capture
            .stop(&mut |f| sound.extend_from_slice(f.sound()))
            .unwrap();
        assert_eq!(sound.len(), golden.len(), "{rate} Hz: length");
        let off_by_one = sound.iter().zip(&golden).filter(|(a, b)| a != b).count();
        let worst = sound
            .iter()
            .zip(&golden)
            .map(|(a, b)| (i32::from(*a) - i32::from(*b)).abs())
            .max();
        assert!(worst <= Some(1), "{rate} Hz: a sample differs by {worst:?}");
        assert!(
            off_by_one * 1_000 <= golden.len(),
            "{rate} Hz: {off_by_one} samples differ by one"
        );
    }
}
