//! Ison's frames as a Shruti dictation's commands.
//!
//! A Shruti dictation hears sound in numbered parts: [`Command::Sound`] frames of a part, then
//! [`Command::Cut`] once the part is complete. Ison's frames carry the 16 kHz sample they start
//! at, which is exactly the dictation's clock, so [`Parts`] only has to decide where a part
//! starts and ends:
//!
//! - [`Cutting::ByHost`] (the default): the host says where, with [`Parts::cut`], from its own
//!   speech detector, a push-to-talk button or the boundaries it already uses. A part opens with
//!   the first frame after a cut.
//! - [`Cutting::AtSilence`]: a [`SpeechDetector`] decides; a part opens at the first voiced
//!   frame (with a little sound before it) and is cut after enough silence.
//!
//! Either way a part is cut before it grows past the longest part a dictation takes.
//!
//! ```
//! use ison_core::{Block, Capture, Settings};
//! use ison_shruti::{Parts, PartSettings};
//! use shruti_core::Command;
//!
//! let mut capture = Capture::new(Settings::new(16_000))?;
//! let mut parts = Parts::new(PartSettings::default());
//! let mut commands = Vec::new();
//! let block = vec![0.1_f32; 1_600];
//! let mut frames = Vec::new();
//! capture.push(Block { samples: &block, offset: 0, at_ms: 0.0 }, &mut |f| frames.push(f))?;
//! for frame in frames {
//!     parts.frame(&frame, &mut commands);
//!     capture.give_back(frame.pcm)?;
//! }
//! parts.cut(true, &mut commands); // the host heard the end of the phrase
//! assert!(matches!(commands.last(), Some(Command::Cut { voiced: true, .. })));
//! # Ok::<(), ison_core::IsonError>(())
//! ```

mod detector;
mod parts;

pub use detector::{EnergyDetector, SpeechDetector};
pub use parts::{Cutting, PartSettings, Parts};
pub use shruti_core::Command;
