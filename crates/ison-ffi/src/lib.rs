//! Ison's C ABI, for Dart FFI, Swift, Kotlin and C hosts, and the same functions exported
//! from WebAssembly for the web.
//!
//! A capture takes blocks at the input rate and writes the 16 kHz PCM16 of every frame it
//! completes, contiguously, into the caller's array: frames follow each other without gaps, so
//! the first written sample's offset and the count say everything. Buffers go back to the pool
//! at once, so only the input rule ([`ison_core::Code::InputGap`]) can end a capture early.
//!
//! Results of the `int32_t` functions: 0 done; otherwise an error code, its text from
//! [`ison_code_name`]: 1 invalid options, 2 unsupported rate, 3 input gap, 4 buffer exhausted,
//! 5 resampler closed, 6 protocol, 7 closed, 8 output array too small, 99 other; −1 null
//! pointer. After an error, [`ison_capture_error`] gives the sentence and the first sample.
//!
//! # Safety
//!
//! Functions marked `unsafe` read or write through the pointers they are given: the handle
//! must come from [`ison_capture_new`] and not be freed; arrays must be valid for the length
//! stated.

#![allow(
    unsafe_code,
    reason = "a C ABI: every pointer is checked for null before use"
)]

use ison_core::{Block, Capture, Code, FrameMs, IsonError, OUTPUT_RATE, Resampler, Settings};

/// A count as a `double`, exact up to 2^53, so a WebAssembly host reads a plain number.
#[allow(
    clippy::as_conversions,
    clippy::cast_precision_loss,
    reason = "exact below 2^53"
)]
fn number_of(value: u64) -> f64 {
    value as f64
}

/// A `double` from the host as a whole count: negative and NaN give 0.
#[allow(
    clippy::as_conversions,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "clamped first"
)]
fn whole(value: f64) -> u64 {
    if value.is_nan() || value <= 0.0 {
        0
    } else {
        value.min(9_007_199_254_740_992.0) as u64
    }
}

/// A capture and its last error.
pub struct IsonCapture {
    capture: Capture,
    error: Option<IsonError>,
    scratch: Vec<f32>,
}

const OUT_TOO_SMALL: i32 = 8;

#[allow(
    clippy::wildcard_enum_match_arm,
    reason = "Code is non_exhaustive: a code added later is CAPTURE_FAILED here"
)]
fn number(code: Code) -> i32 {
    match code {
        Code::InvalidOptions => 1,
        Code::UnsupportedContextRate => 2,
        Code::InputGap => 3,
        Code::BufferExhausted => 4,
        Code::ResamplerClosed => 5,
        Code::Protocol => 6,
        Code::Closed => 7,
        _ => 99,
    }
}

/// The name of an error code, as a NUL-terminated string the library owns.
#[unsafe(no_mangle)]
pub extern "C" fn ison_code_name(code: i32) -> *const u8 {
    let name: &'static [u8] = match code {
        0 => b"OK\0",
        1 => b"INVALID_OPTIONS\0",
        2 => b"UNSUPPORTED_CONTEXT_RATE\0",
        3 => b"INPUT_GAP\0",
        4 => b"BUFFER_EXHAUSTED\0",
        5 => b"RESAMPLER_CLOSED\0",
        6 => b"PROTOCOL\0",
        7 => b"RESOURCES_CLOSED\0",
        OUT_TOO_SMALL => b"OUTPUT_TOO_SMALL\0",
        -1 => b"NULL_POINTER\0",
        _ => b"CAPTURE_FAILED\0",
    };
    name.as_ptr()
}

/// A capture from `input_rate` Hz with frames of `frame_ms` (10 or 20) and a buffer of
/// `buffer_ms`; null with the reason in `*code` (when `code` is not null).
///
/// # Safety
///
/// `code` is null or writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ison_capture_new(
    input_rate: u32,
    frame_ms: u32,
    buffer_ms: u32,
    code: *mut i32,
) -> *mut IsonCapture {
    let frame_ms = if frame_ms == 10 {
        FrameMs::Ten
    } else {
        FrameMs::Twenty
    };
    let settings = Settings {
        input_rate,
        frame_ms,
        buffer_ms,
    };
    let (pointer, result) = match Capture::new(settings) {
        Ok(capture) => {
            let handle = IsonCapture {
                capture,
                error: None,
                scratch: Vec::new(),
            };
            (Box::into_raw(Box::new(handle)), 0)
        }
        Err(error) => (std::ptr::null_mut(), number(error.code)),
    };
    if !code.is_null() {
        // SAFETY: the caller passes a writable i32 or null.
        unsafe { code.write(result) };
    }
    pointer
}

/// Frees a capture.
///
/// # Safety
///
/// `pointer` is from [`ison_capture_new`], freed once, or null.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ison_capture_free(pointer: *mut IsonCapture) {
    if !pointer.is_null() {
        // SAFETY: from ison_capture_new, freed once.
        drop(unsafe { Box::from_raw(pointer) });
    }
}

/// The most 16 kHz samples one push of `input_len` input samples can write: size the output
/// array with it.
///
/// # Safety
///
/// `pointer` is a live capture or null.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ison_capture_max_output(
    pointer: *mut IsonCapture,
    input_len: usize,
) -> usize {
    // SAFETY: a live capture or null.
    let Some(h) = (unsafe { pointer.as_ref() }) else {
        return 0;
    };
    let rate = u64::from(h.capture.settings().input_rate);
    let input = u64::try_from(input_len).unwrap_or(u64::MAX);
    let converted = input
        .saturating_mul(u64::from(OUTPUT_RATE))
        .div_ceil(rate.max(1));
    let frame = u64::try_from(h.capture.settings().frame_ms.samples()).unwrap_or(0);
    usize::try_from(converted.saturating_add(frame.saturating_mul(2))).unwrap_or(usize::MAX)
}

/// Pushes `len` normalized samples (−1 to 1) starting at input offset `offset`; writes the
/// completed frames' samples to `out` (room for `capacity`), their count to `*written` and the
/// first one's 16 kHz offset to `*first_offset`.
///
/// # Safety
///
/// `pointer` is a live capture; `samples` holds `len` values; `out` has room for `capacity`;
/// `written` and `first_offset` are writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ison_capture_push_f32(
    pointer: *mut IsonCapture,
    samples: *const f32,
    len: usize,
    offset: f64,
    out: *mut i16,
    capacity: usize,
    written: *mut usize,
    first_offset: *mut f64,
) -> i32 {
    // SAFETY: as documented.
    let Some(h) = (unsafe { pointer.as_mut() }) else {
        return -1;
    };
    if out.is_null()
        || written.is_null()
        || first_offset.is_null()
        || (samples.is_null() && len > 0)
    {
        return -1;
    }
    let input: &[f32] = if len == 0 {
        &[]
    } else {
        unsafe { std::slice::from_raw_parts(samples, len) }
    };
    // SAFETY: `out` has room for `capacity` samples.
    let output = unsafe { std::slice::from_raw_parts_mut(out, capacity) };
    let result = push(h, input, whole(offset), output);
    finish(h, result, written, first_offset)
}

/// As [`ison_capture_push_f32`], from PCM16 samples.
///
/// # Safety
///
/// As [`ison_capture_push_f32`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ison_capture_push_i16(
    pointer: *mut IsonCapture,
    samples: *const i16,
    len: usize,
    offset: f64,
    out: *mut i16,
    capacity: usize,
    written: *mut usize,
    first_offset: *mut f64,
) -> i32 {
    // SAFETY: as documented.
    let Some(h) = (unsafe { pointer.as_mut() }) else {
        return -1;
    };
    if out.is_null()
        || written.is_null()
        || first_offset.is_null()
        || (samples.is_null() && len > 0)
    {
        return -1;
    }
    let pcm: &[i16] = if len == 0 {
        &[]
    } else {
        unsafe { std::slice::from_raw_parts(samples, len) }
    };
    let mut scratch = std::mem::take(&mut h.scratch);
    scratch.clear();
    scratch.extend(pcm.iter().copied().map(ison_core::pcm16_to_f32));
    // SAFETY: `out` has room for `capacity` samples.
    let output = unsafe { std::slice::from_raw_parts_mut(out, capacity) };
    let result = push(h, &scratch, whole(offset), output);
    h.scratch = scratch;
    finish(h, result, written, first_offset)
}

/// Stops: writes the last samples (the partial frame) to `out`, their count to `*written`, and
/// returns the total number of 16 kHz samples, or −1 for a null pointer.
///
/// # Safety
///
/// As [`ison_capture_push_f32`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ison_capture_stop(
    pointer: *mut IsonCapture,
    out: *mut i16,
    capacity: usize,
    written: *mut usize,
) -> f64 {
    // SAFETY: as documented.
    let Some(h) = (unsafe { pointer.as_mut() }) else {
        return -1.0;
    };
    if out.is_null() || written.is_null() {
        return -1.0;
    }
    // SAFETY: `out` has room for `capacity` samples.
    let output = unsafe { std::slice::from_raw_parts_mut(out, capacity) };
    let mut count = 0_usize;
    let mut overflow = false;
    let stopped = h
        .capture
        .stop(&mut |frame| copy(frame.sound(), output, &mut count, &mut overflow));
    // SAFETY: writable.
    unsafe { written.write(count) };
    match stopped {
        Ok(total) => number_of(total),
        Err(error) => {
            h.error = Some(error);
            -1.0
        }
    }
}

/// The last error's first affected 16 kHz sample (or −1), and its sentence copied into
/// `message` (room for `capacity` bytes, NUL-terminated); returns its code, 0 when none.
///
/// # Safety
///
/// `pointer` is a live capture; `message` is null or has room for `capacity` bytes;
/// `sample_offset` is null or writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ison_capture_error(
    pointer: *mut IsonCapture,
    message: *mut u8,
    capacity: usize,
    sample_offset: *mut f64,
) -> i32 {
    // SAFETY: as documented.
    let Some(h) = (unsafe { pointer.as_ref() }) else {
        return -1;
    };
    let Some(error) = &h.error else { return 0 };
    if !sample_offset.is_null() {
        let at = error.sample_offset.map_or(-1.0, number_of);
        // SAFETY: writable.
        unsafe { sample_offset.write(at) };
    }
    if !message.is_null() && capacity > 0 {
        let bytes = error.message.as_bytes();
        let count = bytes.len().min(capacity.saturating_sub(1));
        // SAFETY: room for `capacity` bytes; `count` + 1 fits.
        unsafe {
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), message, count);
            message.add(count).write(0);
        }
    }
    number(error.code)
}

/// Converts a whole buffer of PCM16 at `input_rate` to 16 kHz in one call, sample-exact
/// (`floor(len × 16000 / input_rate)` samples); returns how many it wrote, or −1 when the rate
/// is unsupported or `out` is too small (size it with `len × 16000 / input_rate + 1`).
///
/// # Safety
///
/// `samples` holds `len` values; `out` has room for `capacity`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ison_convert_i16(
    samples: *const i16,
    len: usize,
    input_rate: u32,
    out: *mut i16,
    capacity: usize,
) -> f64 {
    if out.is_null() || (samples.is_null() && len > 0) {
        return -1.0;
    }
    let pcm: &[i16] = if len == 0 {
        &[]
    } else {
        unsafe { std::slice::from_raw_parts(samples, len) }
    };
    // SAFETY: room for `capacity`.
    let output = unsafe { std::slice::from_raw_parts_mut(out, capacity) };
    convert(pcm, input_rate, output).map_or(-1.0, |count| {
        number_of(u64::try_from(count).unwrap_or(u64::MAX))
    })
}

/// Memory for `len` bytes, for hosts (WebAssembly) that pass arrays through the module's
/// memory; free it with [`ison_dealloc`] and the same `len`.
#[unsafe(no_mangle)]
pub extern "C" fn ison_alloc(len: usize) -> *mut u8 {
    let mut buffer = vec![0_u8; len].into_boxed_slice();
    let pointer = buffer.as_mut_ptr();
    std::mem::forget(buffer);
    pointer
}

/// Frees memory from [`ison_alloc`].
///
/// # Safety
///
/// From [`ison_alloc`] with this length, freed once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ison_dealloc(pointer: *mut u8, len: usize) {
    if !pointer.is_null() {
        // SAFETY: as documented.
        drop(unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(pointer, len)) });
    }
}

fn convert(pcm: &[i16], input_rate: u32, output: &mut [i16]) -> Option<usize> {
    let mut count = 0_usize;
    let mut overflow = false;
    if input_rate == OUTPUT_RATE {
        copy(pcm, output, &mut count, &mut overflow);
        return (!overflow).then_some(count);
    }
    let mut resampler = Resampler::new(input_rate).ok()?;
    let input: Vec<f32> = pcm.iter().copied().map(ison_core::pcm16_to_f32).collect();
    let mut emit = |sample: f32| {
        copy(
            &[ison_core::pcm16(sample)],
            output,
            &mut count,
            &mut overflow,
        )
    };
    resampler.push(&input, &mut emit).ok()?;
    resampler.flush(&mut emit);
    (!overflow).then_some(count)
}

/// Copies samples on after `count`; marks an overflow instead of writing past the end.
fn copy(samples: &[i16], output: &mut [i16], count: &mut usize, overflow: &mut bool) {
    let end = count.saturating_add(samples.len());
    match output.get_mut(*count..end) {
        Some(slot) => {
            slot.copy_from_slice(samples);
            *count = end;
        }
        None => *overflow = true,
    }
}

struct Pushed {
    count: usize,
    first: u64,
}

fn push(
    h: &mut IsonCapture,
    input: &[f32],
    offset: u64,
    output: &mut [i16],
) -> Result<Pushed, i32> {
    let first = h.capture.sent();
    let mut frames = Vec::new();
    let pushed = h.capture.push(
        Block {
            samples: input,
            offset,
            at_ms: 0.0,
        },
        &mut |frame| frames.push(frame),
    );
    let mut count = 0_usize;
    let mut overflow = false;
    for frame in frames {
        copy(frame.sound(), output, &mut count, &mut overflow);
        if let Err(error) = h.capture.give_back(frame.pcm) {
            h.error = Some(error);
        }
    }
    if let Err(error) = pushed {
        let code = number(error.code);
        h.error = Some(error);
        return Err(code);
    }
    if overflow {
        h.error = Some(IsonError::new(
            Code::InvalidOptions,
            "the output array is too small; size it with ison_capture_max_output",
        ));
        return Err(OUT_TOO_SMALL);
    }
    Ok(Pushed { count, first })
}

fn finish(
    h: &mut IsonCapture,
    result: Result<Pushed, i32>,
    written: *mut usize,
    first_offset: *mut f64,
) -> i32 {
    let (pushed, code) = match result {
        Ok(pushed) => (pushed, 0),
        Err(code) => (
            Pushed {
                count: 0,
                first: h.capture.sent(),
            },
            code,
        ),
    };
    // SAFETY: the callers checked both pointers.
    unsafe {
        written.write(pushed.count);
        first_offset.write(number_of(pushed.first));
    }
    code
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::as_conversions,
        clippy::cast_precision_loss,
        clippy::float_cmp,
        reason = "exact small values"
    )]
    use super::*;

    #[test]
    fn a_stream_through_the_c_functions_keeps_every_sample() {
        let mut code = -5;
        let h = unsafe { ison_capture_new(48_000, 20, 300, &mut code) };
        assert!(!h.is_null() && code == 0);
        let block = vec![0.25_f32; 480];
        let mut out = vec![0_i16; unsafe { ison_capture_max_output(h, 480) }];
        let (mut total, mut written, mut first) = (0_u64, 0_usize, 0.0_f64);
        for n in 0..100_u64 {
            let result = unsafe {
                ison_capture_push_f32(
                    h,
                    block.as_ptr(),
                    480,
                    (n * 480) as f64,
                    out.as_mut_ptr(),
                    out.len(),
                    &mut written,
                    &mut first,
                )
            };
            assert_eq!(result, 0);
            assert_eq!(first, total as f64, "frames follow each other");
            total += u64::try_from(written).unwrap();
        }
        let mut tail = vec![0_i16; 640];
        let all = unsafe { ison_capture_stop(h, tail.as_mut_ptr(), tail.len(), &mut written) };
        assert_eq!(all, 16_000.0);
        assert_eq!(total + u64::try_from(written).unwrap(), 16_000);
        let gap = unsafe {
            ison_capture_push_f32(
                h,
                block.as_ptr(),
                480,
                1.0,
                out.as_mut_ptr(),
                out.len(),
                &mut written,
                &mut first,
            )
        };
        assert_eq!(gap, 7, "closed after stop");
        unsafe { ison_capture_free(h) };
    }

    #[test]
    fn a_gap_is_named_with_its_sample() {
        let h = unsafe { ison_capture_new(16_000, 20, 300, std::ptr::null_mut()) };
        let block = vec![0_i16; 320];
        let mut out = vec![0_i16; 1_000];
        let (mut written, mut first) = (0_usize, 0.0_f64);
        let mut push = |offset: f64| unsafe {
            ison_capture_push_i16(
                h,
                block.as_ptr(),
                320,
                offset,
                out.as_mut_ptr(),
                1_000,
                &mut written,
                &mut first,
            )
        };
        assert_eq!(push(0.0), 0);
        assert_eq!(push(400.0), 3);
        let mut message = [0_u8; 128];
        let mut at = 0.0_f64;
        assert_eq!(
            unsafe { ison_capture_error(h, message.as_mut_ptr(), 128, &mut at) },
            3
        );
        assert_eq!(at, 320.0);
        unsafe { ison_capture_free(h) };
    }

    #[test]
    fn a_whole_buffer_converts_to_the_exact_length() {
        let input = vec![1_000_i16; 44_100];
        let mut out = vec![0_i16; 16_001];
        let count = unsafe {
            ison_convert_i16(
                input.as_ptr(),
                input.len(),
                44_100,
                out.as_mut_ptr(),
                out.len(),
            )
        };
        assert_eq!(count, 16_000.0);
        let small =
            unsafe { ison_convert_i16(input.as_ptr(), input.len(), 44_100, out.as_mut_ptr(), 10) };
        assert_eq!(small, -1.0);
    }
}
