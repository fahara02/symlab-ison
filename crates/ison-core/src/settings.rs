//! Capture settings, checked once.

use crate::error::{Code, IsonError};

/// Output sample rate in Hz.
pub const OUTPUT_RATE: u32 = 16_000;
/// Lowest accepted input rate in Hz.
pub const MIN_INPUT_RATE: u32 = 8_000;
/// Highest accepted input rate in Hz.
pub const MAX_INPUT_RATE: u32 = 192_000;
/// Default sink buffer in milliseconds.
pub const DEFAULT_BUFFER_MS: u32 = 300;
/// Highest accepted sink buffer in milliseconds.
pub const MAX_BUFFER_MS: u32 = 5_000;

/// Frame duration.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum FrameMs {
    /// 10 ms, 160 samples.
    Ten,
    /// 20 ms, 320 samples: the default.
    #[default]
    Twenty,
}

impl FrameMs {
    /// Milliseconds.
    #[must_use]
    pub const fn ms(self) -> u32 {
        match self {
            FrameMs::Ten => 10,
            FrameMs::Twenty => 20,
        }
    }

    /// Samples per frame at 16 kHz.
    #[must_use]
    pub const fn samples(self) -> usize {
        match self {
            FrameMs::Ten => 160,
            FrameMs::Twenty => 320,
        }
    }
}

/// Settings of one capture.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Settings {
    /// Sample rate of the input, in Hz; 16000 takes the input as it is, any other rate is
    /// converted.
    pub input_rate: u32,
    /// Frame duration.
    pub frame_ms: FrameMs,
    /// How much sound the sink may hold before giving buffers back, in milliseconds: the pool
    /// has `ceil(buffer_ms / frame_ms)` frames.
    pub buffer_ms: u32,
}

impl Settings {
    /// Settings for this input rate, with 20 ms frames and a 300 ms buffer.
    #[must_use]
    pub const fn new(input_rate: u32) -> Settings {
        Settings {
            input_rate,
            frame_ms: FrameMs::Twenty,
            buffer_ms: DEFAULT_BUFFER_MS,
        }
    }

    /// The number of frame buffers.
    #[must_use]
    pub const fn slots(&self) -> usize {
        let frame = self.frame_ms.ms();
        let slots = self.buffer_ms.div_ceil(frame);
        // At most 500 (5000 / 10), so the cast below cannot lose anything.
        #[allow(clippy::as_conversions, reason = "at most 500")]
        let slots = slots as usize;
        slots
    }

    /// Checks the settings.
    ///
    /// # Errors
    ///
    /// [`Code::UnsupportedContextRate`] for an input rate outside 8 kHz to 192 kHz;
    /// [`Code::InvalidOptions`] for a buffer shorter than one frame or longer than 5 s.
    pub fn check(&self) -> Result<(), IsonError> {
        if !(MIN_INPUT_RATE..=MAX_INPUT_RATE).contains(&self.input_rate) {
            return Err(IsonError::new(
                Code::UnsupportedContextRate,
                format!(
                    "an input rate of {} Hz is outside 8000 to 192000 Hz",
                    self.input_rate
                ),
            ));
        }
        if self.buffer_ms < self.frame_ms.ms() || self.buffer_ms > MAX_BUFFER_MS {
            return Err(IsonError::new(
                Code::InvalidOptions,
                format!(
                    "buffer_ms {} must be between one frame ({} ms) and 5000 ms",
                    self.buffer_ms,
                    self.frame_ms.ms()
                ),
            ));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slots_cover_the_buffer_and_bad_settings_are_named() {
        assert_eq!(Settings::new(48_000).slots(), 15);
        let mut settings = Settings::new(48_000);
        settings.buffer_ms = 5;
        assert_eq!(settings.check().unwrap_err().code, Code::InvalidOptions);
        assert_eq!(
            Settings::new(7_999).check().unwrap_err().code,
            Code::UnsupportedContextRate
        );
    }
}
