//! Ison on the system microphone: Windows (WASAPI), macOS and iOS (Core Audio), Linux (ALSA)
//! and Android (AAudio), through cpal.
//!
//! The device's callback only copies samples, mixed to mono, into a fixed ring; a worker
//! thread runs [`ison_core::Capture`] and calls your sink with each 16 kHz frame. If the sink
//! is so slow that the ring fills, the capture ends with [`Code::InputGap`] naming the first
//! lost sample: sound is never dropped silently.
//!
//! ```no_run
//! use ison_native::{Event, NativeCapture, Options};
//!
//! let capture = NativeCapture::start(Options::default(), |event| match event {
//!     Event::Frame(frame) => { let _pcm = frame.sound(); /* send it on */ }
//!     Event::End { samples } => eprintln!("{samples} samples"),
//!     Event::Error(error) => eprintln!("{error}"),
//! })?;
//! std::thread::sleep(std::time::Duration::from_secs(5));
//! let total = capture.stop()?;
//! # let _ = total;
//! # Ok::<(), ison_core::IsonError>(())
//! ```

mod device;
mod worker;

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::JoinHandle;

pub use ison_core::{Code, Frame, FrameMs, IsonError};

/// What a capture tells its sink.
#[derive(Debug)]
pub enum Event<'a> {
    /// One frame of 16 kHz mono PCM16. Copy what you keep: the buffer is reused once the
    /// sink returns.
    Frame(&'a Frame),
    /// The capture stopped and drained: this many 16 kHz samples were sent in all.
    End {
        /// Samples sent.
        samples: u64,
    },
    /// The capture ended with an error; nothing follows.
    Error(IsonError),
}

/// How to capture.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Options {
    /// The input device whose name contains this text; `None`: the system's default input.
    pub device: Option<String>,
    /// Frame duration.
    pub frame_ms: FrameMs,
    /// How much input the ring between the device and the worker holds, in milliseconds;
    /// 0 means 1000.
    pub ring_ms: u32,
}

/// A running capture from a microphone. Dropping it stops the capture without waiting.
pub struct NativeCapture {
    stream: Option<device::Stream>,
    stop: Arc<AtomicBool>,
    worker: Option<JoinHandle<Result<u64, IsonError>>>,
    input_rate: u32,
}

impl NativeCapture {
    /// Opens the device and starts capturing; `sink` is called on Ison's worker thread.
    ///
    /// # Errors
    ///
    /// [`Code::DeviceUnavailable`] when there is no such input device;
    /// [`Code::UnsupportedFormat`] when it offers nothing Ison reads;
    /// [`Code::DeviceFailed`] when it refuses to start.
    pub fn start<S>(options: Options, sink: S) -> Result<NativeCapture, IsonError>
    where
        S: FnMut(Event<'_>) + Send + 'static,
    {
        let stop = Arc::new(AtomicBool::new(false));
        let (stream, input) = device::open(&options)?;
        let input_rate = input.rate;
        let worker = worker::spawn(input, options.frame_ms, Arc::clone(&stop), sink)?;
        stream.play()?;
        Ok(NativeCapture {
            stream: Some(stream),
            stop,
            worker: Some(worker),
            input_rate,
        })
    }

    /// The device's sample rate, converted to 16 kHz.
    #[must_use]
    pub const fn input_rate(&self) -> u32 {
        self.input_rate
    }

    /// Stops the device, drains what it captured (the last frame may be partial) and returns
    /// the number of 16 kHz samples sent.
    ///
    /// # Errors
    ///
    /// The error that ended the capture, if one did.
    pub fn stop(mut self) -> Result<u64, IsonError> {
        self.halt()
    }

    fn halt(&mut self) -> Result<u64, IsonError> {
        drop(self.stream.take());
        self.stop.store(true, Ordering::Release);
        match self.worker.take().map(JoinHandle::join) {
            Some(Ok(result)) => result,
            Some(Err(_)) => Err(IsonError::new(
                Code::CaptureFailed,
                "the capture worker panicked",
            )),
            None => Err(IsonError::new(
                Code::Closed,
                "the capture was already stopped",
            )),
        }
    }
}

impl Drop for NativeCapture {
    fn drop(&mut self) {
        drop(self.stream.take());
        self.stop.store(true, Ordering::Release);
    }
}

/// The names of the input devices, the default first.
///
/// # Errors
///
/// [`Code::DeviceUnavailable`] when the audio host cannot list its devices.
pub fn input_devices() -> Result<Vec<String>, IsonError> {
    device::names()
}
