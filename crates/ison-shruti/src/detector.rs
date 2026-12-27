//! Deciding whether a frame holds a voice.

/// Tells voiced frames from silent ones. Plug in a trained detector (Silero, WebRTC VAD) here;
/// [`EnergyDetector`] is a plain one for quiet rooms.
pub trait SpeechDetector: Send {
    /// Whether this frame of 16 kHz PCM16 holds a voice.
    fn hears_voice(&mut self, sound: &[i16]) -> bool;
}

/// A frame is voiced when its level is above a threshold, in dB below full scale.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct EnergyDetector {
    /// The level, in dBFS, above which a frame is voiced. −45 suits a quiet room with a close
    /// microphone.
    pub threshold_dbfs: f64,
}

impl Default for EnergyDetector {
    fn default() -> EnergyDetector {
        EnergyDetector {
            threshold_dbfs: -45.0,
        }
    }
}

impl SpeechDetector for EnergyDetector {
    #[allow(
        clippy::float_arithmetic,
        clippy::as_conversions,
        clippy::cast_precision_loss,
        reason = "a level in dB"
    )]
    fn hears_voice(&mut self, sound: &[i16]) -> bool {
        if sound.is_empty() {
            return false;
        }
        let power: f64 = sound
            .iter()
            .map(|sample| f64::from(*sample).powi(2))
            .sum::<f64>()
            / sound.len() as f64;
        let full = 32_768.0_f64 * 32_768.0;
        let level = 10.0 * (power / full).max(1e-12).log10();
        level > self.threshold_dbfs
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_loud_frame_is_voiced_and_a_quiet_one_is_not() {
        let mut detector = EnergyDetector::default();
        assert!(detector.hears_voice(&[3_000; 320]));
        assert!(!detector.hears_voice(&[10; 320]));
        assert!(!detector.hears_voice(&[]));
    }
}
