//! Ison's core: sound in at any rate, 16 kHz mono PCM16 frames out, with every sample
//! accounted for.
//!
//! Speech recognisers want raw 16 kHz, 16-bit, mono sound in small steady pieces. A
//! [`Capture`] takes blocks of samples at the input rate, converts them with the same filter as
//! the browser package, and hands out 10 or 20 ms frames, each stamped with the 16 kHz sample it
//! starts at. Frame buffers come from a fixed pool, so a sink that falls behind ends the capture
//! with a typed error naming the sample, instead of sound being dropped or memory growing. A
//! block that does not start where the last one ended is a gap, and is reported the same way.
//!
//! No clock, thread, device or dependency: the host feeds it. `ison-native` feeds it from the
//! system microphone; `ison-shruti` turns its frames into a Shruti dictation's commands.
//!
//! ```
//! use ison_core::{Block, Capture, Settings};
//!
//! // A second of 48 kHz sound, as a device delivers it: 10 ms blocks.
//! let mut capture = Capture::new(Settings::new(48_000))?;
//! let block = vec![0.0_f32; 480];
//! let mut offsets = Vec::new();
//! for n in 0..100_u64 {
//!     let mut frames = Vec::new();
//!     let at = Block { samples: &block, offset: n * 480, at_ms: n as f64 * 10.0 };
//!     capture.push(at, &mut |frame| frames.push(frame))?;
//!     for frame in frames {
//!         offsets.push(frame.sample_offset); // send frame.sound() on here
//!         capture.give_back(frame.pcm)?;
//!     }
//! }
//! let total = capture.stop(&mut |frame| offsets.push(frame.sample_offset))?;
//! assert_eq!(total, 16_000);
//! assert_eq!(offsets.len(), 50);
//! assert_eq!(offsets[1], 320);
//! # Ok::<(), ison_core::IsonError>(())
//! ```

mod capture;
mod error;
mod pcm;
mod pool;
mod resampler;
mod sankshep;
mod settings;

pub use capture::{Block, Capture, Frame};
pub use error::{Code, IsonError};
pub use pcm::{pcm16, pcm16_slice_to_f32, pcm16_to_f32, pcm16_to_le_bytes};
pub use pool::Pool;
pub use resampler::{PHASES, Resampler, sin_pi};
pub use sankshep::{
    Codec, SANKSHEP_BACKLOG_MS_DEFAULT, SankshepLimits, SankshepView, choose_codec,
};
pub use settings::{
    DEFAULT_BUFFER_MS, FrameMs, MAX_BUFFER_MS, MAX_INPUT_RATE, MIN_INPUT_RATE, OUTPUT_RATE,
    Settings,
};
