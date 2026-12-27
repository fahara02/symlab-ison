//! The worker thread: reads the ring, runs the capture, calls the sink.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::JoinHandle;
use std::time::Duration;

use ison_core::{Block, Capture, Code, Frame, FrameMs, IsonError, Settings};

use crate::Event;
use crate::device::Input;

/// How long the worker sleeps when the ring is empty: a quarter of the shortest frame.
const IDLE: Duration = Duration::from_micros(2_500);
/// The most samples read from the ring per block.
const BLOCK_MAX: usize = 4_096;

/// Starts the worker.
pub fn spawn<S>(
    input: Input,
    frame_ms: FrameMs,
    stop: Arc<AtomicBool>,
    sink: S,
) -> Result<JoinHandle<Result<u64, IsonError>>, IsonError>
where
    S: FnMut(Event<'_>) + Send + 'static,
{
    let mut settings = Settings::new(input.rate);
    settings.frame_ms = frame_ms;
    let capture = Capture::new(settings)?;
    std::thread::Builder::new()
        .name("ison-capture".to_owned())
        .spawn(move || {
            Worker {
                input,
                capture,
                sink,
                block: Vec::with_capacity(BLOCK_MAX),
            }
            .run(&stop)
        })
        .map_err(|error| IsonError::new(Code::CaptureFailed, format!("no worker thread: {error}")))
}

struct Worker<S> {
    input: Input,
    capture: Capture,
    sink: S,
    block: Vec<f32>,
}

impl<S: FnMut(Event<'_>)> Worker<S> {
    fn run(mut self, stop: &AtomicBool) -> Result<u64, IsonError> {
        let result = self.work(stop);
        match &result {
            Ok(samples) => (self.sink)(Event::End { samples: *samples }),
            Err(error) => (self.sink)(Event::Error(error.clone())),
        }
        result
    }

    fn work(&mut self, stop: &AtomicBool) -> Result<u64, IsonError> {
        loop {
            let stopping = stop.load(Ordering::Acquire);
            self.check_device()?;
            let read = self.read_block()?;
            if read == 0 && stopping {
                return self.finish();
            }
            if read == 0 {
                std::thread::sleep(IDLE);
            }
        }
    }

    /// Ends with the device's error, or with a gap when the ring overflowed.
    fn check_device(&mut self) -> Result<(), IsonError> {
        let failure = self.input.failed.lock().ok().and_then(|slot| slot.clone());
        if let Some(message) = failure {
            let error = IsonError::new(Code::DeviceFailed, format!("the device failed: {message}"));
            return Err(self.capture.fail(error));
        }
        let lost = self.input.lost.load(Ordering::Acquire);
        if lost > 0 && self.input.ring.is_empty() {
            let message = format!(
                "{lost} input samples found the ring full after input sample {}: the sink is too slow",
                self.capture.received()
            );
            return Err(self.capture.fail(IsonError::new(Code::InputGap, message)));
        }
        Ok(())
    }

    fn read_block(&mut self) -> Result<usize, IsonError> {
        let available = self.input.ring.slots().min(BLOCK_MAX);
        if available == 0 {
            return Ok(0);
        }
        self.block.clear();
        if let Ok(chunk) = self.input.ring.read_chunk(available) {
            let (first, second) = chunk.as_slices();
            self.block.extend_from_slice(first);
            self.block.extend_from_slice(second);
            chunk.commit_all();
        }
        let offset = self.capture.received();
        let block = std::mem::take(&mut self.block);
        let mut frames: Vec<Frame> = Vec::new();
        let pushed = self.capture.push(
            Block {
                samples: &block,
                offset,
                at_ms: 0.0,
            },
            &mut |frame| frames.push(frame),
        );
        self.block = block;
        self.deliver(frames)?;
        pushed.map(|()| available)
    }

    fn deliver(&mut self, frames: Vec<Frame>) -> Result<(), IsonError> {
        for frame in frames {
            (self.sink)(Event::Frame(&frame));
            self.capture.give_back(frame.pcm)?;
        }
        Ok(())
    }

    fn finish(&mut self) -> Result<u64, IsonError> {
        let mut frames = Vec::new();
        let total = self.capture.stop(&mut |frame| frames.push(frame));
        for frame in &frames {
            (self.sink)(Event::Frame(frame));
        }
        total
    }
}
