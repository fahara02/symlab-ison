//! Typed errors: a stable code, a sentence, and the first affected sample when known.

use std::fmt;

/// Stable codes for failures raised by Ison. The names match the browser package's codes, so a
/// log or a dashboard reads the same on every platform.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum Code {
    /// A setting is out of range or contradicts another.
    InvalidOptions,
    /// The input rate is outside 8 kHz to 192 kHz.
    UnsupportedContextRate,
    /// Input arrived with a sample offset other than the next expected one: sound was lost
    /// before Ison saw it.
    InputGap,
    /// Every frame buffer is out with the sink: the sink fell behind for longer than the
    /// buffer allows, and sound would be lost.
    BufferExhausted,
    /// The resampler was used after it was flushed.
    ResamplerClosed,
    /// A buffer came back that was the wrong size or was never handed out.
    Protocol,
    /// The capture already ended; nothing more is taken.
    Closed,
    /// The audio track or input device ended before the capture was stopped.
    TrackEnded,
    /// The sink reported a failure.
    SinkFailed,
    /// No input device, or the named one is not there.
    DeviceUnavailable,
    /// The input device refused the stream or failed while running.
    DeviceFailed,
    /// The device offers no sample format or channel layout Ison can read.
    UnsupportedFormat,
    /// Starting took longer than the timeout.
    StartTimeout,
    /// Draining took longer than the timeout.
    DrainTimeout,
    /// Anything else.
    CaptureFailed,
}

impl Code {
    /// The code as the browser package writes it, for example `"INPUT_GAP"`.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Code::InvalidOptions => "INVALID_OPTIONS",
            Code::UnsupportedContextRate => "UNSUPPORTED_CONTEXT_RATE",
            Code::InputGap => "INPUT_GAP",
            Code::BufferExhausted => "BUFFER_EXHAUSTED",
            Code::ResamplerClosed => "RESAMPLER_CLOSED",
            Code::Protocol => "PROTOCOL",
            Code::Closed => "RESOURCES_CLOSED",
            Code::TrackEnded => "TRACK_ENDED",
            Code::SinkFailed => "SINK_FAILED",
            Code::DeviceUnavailable => "DEVICE_UNAVAILABLE",
            Code::DeviceFailed => "DEVICE_FAILED",
            Code::UnsupportedFormat => "UNSUPPORTED_FORMAT",
            Code::StartTimeout => "START_TIMEOUT",
            Code::DrainTimeout => "DRAIN_TIMEOUT",
            Code::CaptureFailed => "CAPTURE_FAILED",
        }
    }
}

impl fmt::Display for Code {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// An error raised by Ison.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IsonError {
    /// What went wrong, as a stable code.
    pub code: Code,
    /// A sentence for a person.
    pub message: String,
    /// The first output sample (16 kHz) affected, when known.
    pub sample_offset: Option<u64>,
}

impl IsonError {
    /// An error with a code and a sentence.
    #[must_use]
    pub fn new(code: Code, message: impl Into<String>) -> IsonError {
        IsonError {
            code,
            message: message.into(),
            sample_offset: None,
        }
    }

    /// The same error, naming the first affected sample.
    #[must_use]
    pub fn at(mut self, sample_offset: u64) -> IsonError {
        self.sample_offset = Some(sample_offset);
        self
    }
}

impl fmt::Display for IsonError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.sample_offset {
            Some(offset) => write!(
                formatter,
                "{}: {} (at sample {offset})",
                self.code, self.message
            ),
            None => write!(formatter, "{}: {}", self.code, self.message),
        }
    }
}

impl std::error::Error for IsonError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_read_as_the_browser_package_writes_them() {
        assert_eq!(Code::InputGap.as_str(), "INPUT_GAP");
        let error = IsonError::new(Code::BufferExhausted, "the sink fell behind").at(320);
        assert_eq!(
            error.to_string(),
            "BUFFER_EXHAUSTED: the sink fell behind (at sample 320)"
        );
    }
}
