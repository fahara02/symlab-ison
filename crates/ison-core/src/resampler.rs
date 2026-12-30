//! A streaming polyphase windowed-sinc resampler to 16 kHz: the browser package's converter,
//! bit for bit. Same filter (Kaiser window, β 6.25, cutoff 0.4795 of the lower rate, 256
//! phases), taps computed with +, −, ×, ÷ and `sqrt` alone (IEEE 754 fixes every bit of those;
//! a library `sin` may differ in the last place), and every output one sum in a fixed order at
//! double precision, rounded once to single. `tests/vectors.json` pins it for the JavaScript
//! package to check.

#![allow(
    clippy::indexing_slicing,
    clippy::arithmetic_side_effects,
    clippy::float_arithmetic,
    clippy::as_conversions,
    reason = "signal processing: indices are bounded by the window built for them"
)]

use crate::error::{Code, IsonError};
use crate::settings::{MAX_INPUT_RATE, MIN_INPUT_RATE, OUTPUT_RATE};

/// Filter phases between two input samples.
pub const PHASES: usize = 256;
const MIN_TAPS: usize = 161;
const TRANSITION_WIDTH: usize = 12;
const CUTOFF_RATIO: f64 = 0.4795;
const KAISER_BETA: f64 = 6.25;
const SINE_TERMS: u32 = 14;

fn bessel_i0(value: f64) -> f64 {
    let mut sum = 1.0;
    let mut term = 1.0;
    for order in 1..80_u32 {
        let order = f64::from(order);
        term *= (value * value) / (4.0 * order * order);
        sum += term;
        if term <= sum * 1e-12 {
            break;
        }
    }
    sum
}

/// sin(πx) from its Taylor series after reduction to [−½, ½]: the same bits on every platform,
/// and the same as the browser package's `sinPi`.
#[must_use]
pub fn sin_pi(x: f64) -> f64 {
    let whole = (x + 0.5).floor();
    let angle = std::f64::consts::PI * (x - whole);
    let square = angle * angle;
    let mut term = angle;
    let mut sum = angle;
    for order in 1..SINE_TERMS {
        term = (term * -square) / f64::from(2 * order * (2 * order + 1));
        sum += term;
    }
    if whole % 2.0 == 0.0 { sum } else { -sum }
}

fn tap_value(distance: f64, cutoff: f64, half: f64, denominator: f64) -> f64 {
    let x = 2.0 * cutoff * distance;
    let sinc = if x == 0.0 {
        1.0
    } else {
        sin_pi(x) / (std::f64::consts::PI * x)
    };
    let ratio = distance / (half + 0.5);
    let window = if ratio.abs() >= 1.0 {
        0.0
    } else {
        bessel_i0(KAISER_BETA * (1.0 - ratio * ratio).sqrt()) / denominator
    };
    window * sinc
}

/// One row of coefficients for one phase, normalized to sum to one.
fn phase_row(phase: usize, taps: usize, cutoff: f64, row: &mut [f32]) {
    let half = (taps - 1) as f64 / 2.0;
    let denominator = bessel_i0(KAISER_BETA);
    let mut total = 0.0;
    for (tap, slot) in row.iter_mut().enumerate() {
        let raw = tap_value(
            tap as f64 - half - phase as f64 / PHASES as f64,
            cutoff,
            half,
            denominator,
        );
        // Stored as f32, as the browser package's table is, but summed at full precision.
        *slot = raw as f32;
        total += raw;
    }
    for slot in row.iter_mut() {
        *slot = (f64::from(*slot) / total) as f32;
    }
}

fn create_table(input_rate: u32, output_rate: u32, taps: usize) -> Vec<f32> {
    let cutoff = CUTOFF_RATIO * (f64::from(output_rate) / f64::from(input_rate)).min(1.0);
    let mut table = vec![0.0_f32; taps * PHASES];
    for (phase, row) in table.chunks_exact_mut(taps).enumerate() {
        phase_row(phase, taps, cutoff, row);
    }
    // Phase 0 is made exactly symmetric, so its convolution can add pairs.
    let mid = (taps - 1) / 2;
    for tap in 0..mid {
        let pair = taps - 1 - tap;
        let average = ((f64::from(table[tap]) + f64::from(table[pair])) / 2.0) as f32;
        table[tap] = average;
        table[pair] = average;
    }
    table
}

/// Streaming converter from any input rate between 8 kHz and 192 kHz to 16 kHz.
#[derive(Clone, Debug)]
pub struct Resampler {
    input_rate: u32,
    output_rate: u32,
    taps: usize,
    half: usize,
    table: Vec<f32>,
    history: Vec<f32>,
    window: Vec<f32>,
    total: i64,
    count: u64,
    center: i64,
    phase: u64,
    closed: bool,
}

impl Resampler {
    /// A resampler from `input_rate` Hz to 16 kHz.
    ///
    /// # Errors
    ///
    /// [`Code::UnsupportedContextRate`] when the rate is outside 8 kHz to 192 kHz.
    pub fn new(input_rate: u32) -> Result<Resampler, IsonError> {
        Resampler::between(input_rate, OUTPUT_RATE)
    }

    /// A resampler between any two rates from 8 kHz to 192 kHz, up or down (16 kHz to 8 kHz for
    /// a telephone line, say), with the same filter: it passes up to 0.4795 of the lower rate.
    ///
    /// # Errors
    ///
    /// [`Code::UnsupportedContextRate`] when either rate is outside 8 kHz to 192 kHz.
    pub fn between(input_rate: u32, output_rate: u32) -> Result<Resampler, IsonError> {
        for rate in [input_rate, output_rate] {
            if !(MIN_INPUT_RATE..=MAX_INPUT_RATE).contains(&rate) {
                return Err(IsonError::new(
                    Code::UnsupportedContextRate,
                    format!("a rate of {rate} Hz is outside 8000 to 192000 Hz"),
                ));
            }
        }
        let wanted = MIN_TAPS
            .max(2 * (TRANSITION_WIDTH * input_rate as usize).div_ceil(output_rate as usize));
        let taps = if wanted % 2 == 0 { wanted + 1 } else { wanted };
        Ok(Resampler {
            input_rate,
            output_rate,
            taps,
            half: (taps - 1) / 2,
            table: create_table(input_rate, output_rate, taps),
            history: vec![0.0; taps],
            window: vec![0.0; taps],
            total: 0,
            count: 0,
            center: 0,
            phase: 0,
            closed: false,
        })
    }

    /// The output rate.
    #[must_use]
    pub const fn output_rate(&self) -> u32 {
        self.output_rate
    }

    /// The input rate.
    #[must_use]
    pub const fn input_rate(&self) -> u32 {
        self.input_rate
    }

    /// Output samples produced so far.
    #[must_use]
    pub const fn produced(&self) -> u64 {
        self.count
    }

    /// Taps per phase.
    #[must_use]
    pub const fn taps(&self) -> usize {
        self.taps
    }

    /// The filter, [`PHASES`] rows of [`Resampler::taps`]: for checking it against the browser
    /// package.
    #[must_use]
    pub fn coefficients(&self) -> &[f32] {
        &self.table
    }

    /// Feeds one block and emits every output sample its look-ahead allows.
    ///
    /// # Errors
    ///
    /// [`Code::ResamplerClosed`] after [`Resampler::flush`].
    pub fn push(&mut self, input: &[f32], emit: &mut dyn FnMut(f32)) -> Result<(), IsonError> {
        if self.closed {
            return Err(IsonError::new(
                Code::ResamplerClosed,
                "the resampler was already flushed",
            ));
        }
        if input.is_empty() {
            return Ok(());
        }
        let needed = self.taps + input.len();
        if self.window.len() < needed {
            self.window.resize(needed, 0.0);
        }
        self.window[..self.taps].copy_from_slice(&self.history);
        self.window[self.taps..needed].copy_from_slice(input);
        let base = self.total - self.taps as i64;
        self.total += input.len() as i64;
        let window = std::mem::take(&mut self.window);
        self.render(&window, base, None, emit);
        self.history
            .copy_from_slice(&window[input.len()..input.len() + self.taps]);
        self.window = window;
        Ok(())
    }

    /// Emits the samples the look-ahead held back, so the output length is
    /// `floor(input × output_rate / input_rate)`. A second call does nothing.
    pub fn flush(&mut self, emit: &mut dyn FnMut(f32)) {
        if self.closed {
            return;
        }
        self.closed = true;
        let expected = (self.total as u64).saturating_mul(u64::from(self.output_rate))
            / u64::from(self.input_rate);
        let Some(remaining) = expected.checked_sub(self.count).filter(|left| *left > 0) else {
            return;
        };
        let mut window = vec![0.0_f32; self.taps * 2];
        window[..self.taps].copy_from_slice(&self.history);
        let base = self.total - self.taps as i64;
        self.render(&window, base, Some(remaining), emit);
    }

    /// Renders output samples whose window lies inside `window`; with `limit`, exactly that
    /// many (the flush), otherwise as many as the look-ahead allows.
    fn render(&mut self, window: &[f32], base: i64, limit: Option<u64>, emit: &mut dyn FnMut(f32)) {
        let mut produced = 0_u64;
        loop {
            let more = match limit {
                Some(limit) => produced < limit,
                None => self.center + (self.half as i64) < self.total,
            };
            if !more {
                break;
            }
            let row = (self.phase as usize * PHASES) / self.output_rate as usize;
            let offset = (self.center - self.half as i64 - base) as usize;
            emit(self.convolve(window, offset, row));
            produced += 1;
            self.advance();
        }
    }

    fn advance(&mut self) {
        self.phase += u64::from(self.input_rate);
        self.center += (self.phase / u64::from(self.output_rate)) as i64;
        self.phase %= u64::from(self.output_rate);
        self.count += 1;
    }

    /// Row 0 is symmetric: each pair of samples is added, then multiplied once, in tap order,
    /// the centre last. Any other row is one sum in tap order. The browser package sums the same
    /// way, so the two agree to the bit.
    fn convolve(&self, window: &[f32], offset: usize, row: usize) -> f32 {
        let taps = self.taps;
        let samples = &window[offset..offset + taps];
        let mut sum = 0.0_f64;
        if row != 0 {
            let coefficients = &self.table[row * taps..row * taps + taps];
            for (sample, coefficient) in samples.iter().zip(coefficients) {
                sum += f64::from(*sample) * f64::from(*coefficient);
            }
            return sum as f32;
        }
        let mid = self.half;
        for tap in 0..mid {
            let pair = f64::from(samples[tap]) + f64::from(samples[taps - 1 - tap]);
            sum += pair * f64::from(self.table[tap]);
        }
        (sum + f64::from(samples[mid]) * f64::from(self.table[mid])) as f32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(rate: u32, input: &[f32], block: usize) -> Vec<f32> {
        let mut resampler = Resampler::new(rate).unwrap();
        let mut out = Vec::new();
        for chunk in input.chunks(block) {
            resampler
                .push(chunk, &mut |sample| out.push(sample))
                .unwrap();
        }
        resampler.flush(&mut |sample| out.push(sample));
        out
    }

    fn tone(rate: u32, hz: f64, seconds: f64) -> Vec<f32> {
        let count = (f64::from(rate) * seconds) as usize;
        (0..count)
            .map(|n| {
                (0.5 * (2.0 * std::f64::consts::PI * hz * n as f64 / f64::from(rate)).sin()) as f32
            })
            .collect()
    }

    fn level_db(samples: &[f32]) -> f64 {
        let middle = &samples[samples.len() / 4..samples.len() * 3 / 4];
        let power: f64 =
            middle.iter().map(|s| f64::from(*s).powi(2)).sum::<f64>() / middle.len() as f64;
        10.0 * (power / 0.125).log10()
    }

    #[test]
    fn the_output_has_exactly_the_expected_length_for_any_block_size() {
        for rate in [8_000, 22_050, 44_100, 48_000, 96_000] {
            let input = tone(rate, 440.0, 1.3);
            let expected = input.len() as u64 * 16_000 / u64::from(rate);
            for block in [1, 127, 128, 480, 4_096] {
                assert_eq!(
                    run(rate, &input, block).len() as u64,
                    expected,
                    "{rate} Hz, {block}"
                );
            }
        }
    }

    #[test]
    fn block_size_does_not_change_a_single_sample() {
        let input = tone(44_100, 1_000.0, 0.5);
        assert_eq!(run(44_100, &input, 128), run(44_100, &input, 1_000));
    }

    #[test]
    fn the_speech_band_passes_and_tones_above_8_khz_are_stopped() {
        for rate in [44_100, 48_000] {
            assert!(level_db(&run(rate, &tone(rate, 6_000.0, 1.0), 480)).abs() < 0.5);
            assert!(level_db(&run(rate, &tone(rate, 9_000.0, 1.0), 480)) < -60.0);
        }
    }

    fn run_between(from: u32, to: u32, input: &[f32]) -> Vec<f32> {
        let mut resampler = Resampler::between(from, to).unwrap();
        let mut out = Vec::new();
        for chunk in input.chunks(160) {
            resampler
                .push(chunk, &mut |sample| out.push(sample))
                .unwrap();
        }
        resampler.flush(&mut |sample| out.push(sample));
        out
    }

    #[test]
    fn sixteen_to_eight_khz_keeps_the_telephone_band_and_stops_what_would_fold() {
        let input = tone(16_000, 1_000.0, 1.0);
        let out = run_between(16_000, 8_000, &input);
        assert_eq!(out.len(), 8_000, "exactly half");
        assert!(level_db(&out).abs() < 0.5, "1 kHz passes");
        let high = run_between(16_000, 8_000, &tone(16_000, 5_000.0, 1.0));
        assert!(
            level_db(&high) < -60.0,
            "5 kHz would fold to 3 kHz: stopped"
        );
        for block in [1, 159, 160, 1_000] {
            let mut resampler = Resampler::between(16_000, 8_000).unwrap();
            let mut count = 0;
            for chunk in input.chunks(block) {
                resampler.push(chunk, &mut |_| count += 1).unwrap();
            }
            resampler.flush(&mut |_| count += 1);
            assert_eq!(count, 8_000, "block {block}");
        }
    }

    #[test]
    fn up_then_down_returns_the_telephone_band() {
        let input = tone(8_000, 800.0, 0.5);
        let back = run_between(16_000, 8_000, &run_between(8_000, 16_000, &input));
        assert_eq!(back.len(), input.len());
        assert!((level_db(&back) - level_db(&input)).abs() < 0.5);
        assert_eq!(
            Resampler::between(16_000, 4_000).unwrap_err().code,
            Code::UnsupportedContextRate
        );
    }

    #[test]
    fn a_rate_out_of_range_is_refused_and_a_flushed_one_takes_nothing() {
        assert_eq!(
            Resampler::new(4_000).unwrap_err().code,
            Code::UnsupportedContextRate
        );
        let mut resampler = Resampler::new(48_000).unwrap();
        resampler.flush(&mut |_| {});
        let refused = resampler.push(&[0.0], &mut |_| {}).unwrap_err();
        assert_eq!(refused.code, Code::ResamplerClosed);
    }
}
