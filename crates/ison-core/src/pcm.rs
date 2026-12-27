//! PCM16 conversion, the same rules as the browser package.

/// Quantizes a normalized sample (−1 to 1) to signed 16-bit PCM: clipped, scaled by 32768 below
/// zero and 32767 above, rounded half up as JavaScript's `Math.round` does. NaN gives 0.
#[must_use]
#[allow(
    clippy::as_conversions,
    reason = "the value is clipped to the i16 range first"
)]
pub fn pcm16(sample: f32) -> i16 {
    if sample.is_nan() {
        return 0;
    }
    let clipped = sample.clamp(-1.0, 1.0);
    let scale = if clipped < 0.0 { 32_768.0 } else { 32_767.0 };
    let scaled = f64::from(clipped) * scale;
    (scaled + 0.5).floor() as i16
}

/// The centre of a PCM16 value's quantization bin, so `pcm16(pcm16_to_f32(v)) == v` for every
/// value.
#[must_use]
pub fn pcm16_to_f32(value: i16) -> f32 {
    match value {
        0 => 0.0,
        negative if negative < 0 => (f32::from(negative) / 32_768.0).max(-1.0),
        positive => (f32::from(positive) / 32_767.0).min(1.0),
    }
}

/// Converts interleaved PCM16 to normalized samples.
#[must_use]
pub fn pcm16_slice_to_f32(values: &[i16]) -> Vec<f32> {
    values.iter().copied().map(pcm16_to_f32).collect()
}

/// Little-endian bytes of PCM16 samples, the wire form most speech services take.
#[must_use]
pub fn pcm16_to_le_bytes(values: &[i16]) -> Vec<u8> {
    values
        .iter()
        .flat_map(|value| value.to_le_bytes())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_pcm16_value_survives_the_round_trip() {
        for value in i16::MIN..=i16::MAX {
            assert_eq!(pcm16(pcm16_to_f32(value)), value, "{value}");
        }
    }

    #[test]
    fn clipping_and_rounding_match_the_browser_package() {
        assert_eq!(pcm16(1.5), 32_767);
        assert_eq!(pcm16(-1.5), -32_768);
        assert_eq!(pcm16(f32::NAN), 0);
        assert_eq!(pcm16(0.5), 16_384); // 16383.5 rounds up
        assert_eq!(pcm16(-0.5), -16_384);
        assert_eq!(pcm16_to_le_bytes(&[1, -2]), vec![1, 0, 0xfe, 0xff]);
    }
}
