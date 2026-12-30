#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::arithmetic_side_effects,
    clippy::as_conversions,
    clippy::float_arithmetic,
    unused_results,
    reason = "a test: a failed step should stop it loudly"
)]
//! The vectors the browser package is checked against, written by this crate: the filter's taps
//! and the output of fixed inputs, as FNV-1a digests of their bits. The JavaScript test
//! (`test/resampler-vectors.test.mjs`) builds the same inputs and must reach the same digests,
//! which proves the two converters agree to the bit. With `ISON_VECTORS_WRITE=1` it writes them.

use ison_core::{Resampler, pcm16};

const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;
/// Blocks of one render quantum, as the worklet feeds the converter.
const BLOCK: usize = 128;

/// (input rate, output rate, seed)
const CASES: [(u32, u32, u32); 9] = [
    (8_000, 16_000, 1),
    (11_025, 16_000, 2),
    (22_050, 16_000, 3),
    (32_000, 16_000, 4),
    (44_100, 16_000, 5),
    (48_000, 16_000, 6),
    (96_000, 16_000, 7),
    (192_000, 16_000, 8),
    (16_000, 8_000, 9),
];

fn fnv(bytes: impl Iterator<Item = u8>) -> String {
    let hash = bytes.fold(FNV_OFFSET, |hash, byte| {
        (hash ^ u64::from(byte)).wrapping_mul(FNV_PRIME)
    });
    format!("{hash:016x}")
}

/// Half a second of xorshift32 noise at a quarter of full scale over a 64-sample triangle at
/// half scale, with four full-scale samples every 997: values every platform builds alike.
fn input(rate: u32, seed: u32) -> Vec<f32> {
    let mut state = seed;
    (0..rate as usize / 2)
        .map(|index| {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            if index % 997 < 4 {
                return if index % 2 == 0 { 1.0 } else { -1.0 };
            }
            let noise = f64::from(state >> 8) / 16_777_216.0 * 2.0 - 1.0;
            let triangle = (f64::from(((index % 64) as i32 - 32).unsigned_abs()) - 16.0) / 32.0;
            (noise * 0.25 + triangle * 0.5) as f32
        })
        .collect()
}

fn convert(resampler: &mut Resampler, input: &[f32]) -> Vec<f32> {
    let mut output = Vec::new();
    for block in input.chunks(BLOCK) {
        resampler
            .push(block, &mut |sample| output.push(sample))
            .unwrap();
    }
    resampler.flush(&mut |sample| output.push(sample));
    output
}

fn case_line(input_rate: u32, output_rate: u32, seed: u32) -> String {
    let samples = input(input_rate, seed);
    let mut resampler = Resampler::between(input_rate, output_rate).unwrap();
    let table = fnv(resampler
        .coefficients()
        .iter()
        .flat_map(|c| c.to_le_bytes()));
    let taps = resampler.taps();
    let output = convert(&mut resampler, &samples);
    let bits = fnv(output.iter().flat_map(|s| s.to_le_bytes()));
    let pcm = fnv(output.iter().flat_map(|s| pcm16(*s).to_le_bytes()));
    let probes: Vec<String> = [0, 1, 2, 1_000, output.len() / 2, output.len() - 1]
        .iter()
        .map(|&index| format!("[{index}, \"{:08x}\"]", output[index].to_bits()))
        .collect();
    format!(
        "    {{ \"inputRate\": {input_rate}, \"outputRate\": {output_rate}, \"seed\": {seed}, \"length\": {}, \"taps\": {taps}, \"tableFnv1a\": \"{table}\", \"outputs\": {}, \"outputFnv1a\": \"{bits}\", \"pcm16Fnv1a\": \"{pcm}\", \"probes\": [{}] }}",
        samples.len(),
        output.len(),
        probes.join(", ")
    )
}

/// Writes or checks `tests/vectors.json`. With `ISON_VECTORS_WRITE=1` it writes them.
#[test]
fn the_vectors_file_matches() {
    let lines: Vec<String> = CASES
        .iter()
        .map(|&(input_rate, output_rate, seed)| case_line(input_rate, output_rate, seed))
        .collect();
    let text = format!(
        "{{\n  \"about\": \"Written by ison-core (cargo test --test vectors). Digests are FNV-1a 64 over little-endian bits. The browser package must match every one.\",\n  \"block\": {BLOCK},\n  \"cases\": [\n{}\n  ]\n}}\n",
        lines.join(",\n")
    );
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/vectors.json");
    if std::env::var("ISON_VECTORS_WRITE").is_ok_and(|value| value == "1") {
        std::fs::write(path, &text).unwrap();
    }
    let Ok(kept) = std::fs::read_to_string(path) else {
        return; // the published crate leaves the vectors out
    };
    assert_eq!(
        kept.replace("\r\n", "\n"),
        text,
        "tests/vectors.json is out of date: run with ISON_VECTORS_WRITE=1"
    );
}

#[test]
fn the_sine_agrees_with_the_library_to_the_last_bits() {
    for step in -4_000..=4_000 {
        let x = f64::from(step) / 997.0;
        let error = (ison_core::sin_pi(x) - (std::f64::consts::PI * x).sin()).abs();
        assert!(error < 1e-14, "{x}: {error}");
    }
}
