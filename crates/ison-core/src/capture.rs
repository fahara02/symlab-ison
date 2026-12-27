//! One capture: input blocks in, numbered 16 kHz PCM16 frames out, every sample accounted for.

use crate::error::{Code, IsonError};
use crate::pcm::{pcm16, pcm16_to_f32};
use crate::pool::Pool;
use crate::resampler::Resampler;
use crate::settings::{OUTPUT_RATE, Settings};

/// One block of input as the host captured it.
#[derive(Clone, Copy, Debug)]
pub struct Block<'a> {
    /// Mono samples, normalized to −1 to 1, at the input rate.
    pub samples: &'a [f32],
    /// The input-rate offset of the first sample: the number of input samples captured
    /// before it. The next block must start where this one ends, or the capture ends with
    /// [`Code::InputGap`].
    pub offset: u64,
    /// The host's clock, in milliseconds, at the first sample; 0 when unknown.
    pub at_ms: f64,
}

/// One frame of 16 kHz mono PCM16.
#[derive(Clone, Debug, PartialEq)]
pub struct Frame {
    /// Frames numbered from 0.
    pub sequence: u64,
    /// The 16 kHz offset of the first sample: samples sent in earlier frames.
    pub sample_offset: u64,
    /// The samples; only the first [`Frame::samples`] are sound.
    pub pcm: Box<[i16]>,
    /// The number of samples of sound.
    pub samples: usize,
    /// Shorter than a full frame: only the last frame of a capture is.
    pub partial: bool,
    /// The host's clock at the first sample, in milliseconds (from [`Block::at_ms`]).
    pub first_sample_at_ms: f64,
    /// Frame buffers out with the sink when this frame was made, this one included: 1 means
    /// the sink keeps up.
    pub buffered: usize,
}

impl Frame {
    /// The samples of sound.
    #[must_use]
    pub fn sound(&self) -> &[i16] {
        self.pcm.get(..self.samples).unwrap_or(&self.pcm)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum State {
    Running,
    Ended,
}

/// One capture. Feed it blocks with [`Capture::push`]; it hands out frames as they fill. Give
/// each frame's buffer back with [`Capture::give_back`] once it is sent: a sink that keeps more
/// than the buffer allows ends the capture with [`Code::BufferExhausted`], never by dropping
/// sound. After any error the capture has ended and takes nothing more.
#[derive(Debug)]
pub struct Capture {
    settings: Settings,
    resampler: Option<Resampler>,
    pool: Pool,
    frame: Option<Box<[i16]>>,
    filled: usize,
    offset: u64,
    received: u64,
    sequence: u64,
    first_at_ms: f64,
    block_offset: u64,
    block_at_ms: f64,
    state: State,
}

impl Capture {
    /// A capture with these settings.
    ///
    /// # Errors
    ///
    /// The settings' problem, see [`Settings::check`].
    pub fn new(settings: Settings) -> Result<Capture, IsonError> {
        settings.check()?;
        let resampler = if settings.input_rate == OUTPUT_RATE {
            None
        } else {
            Some(Resampler::new(settings.input_rate)?)
        };
        Ok(Capture {
            settings,
            resampler,
            pool: Pool::new(settings.frame_ms.samples(), settings.slots()),
            frame: None,
            filled: 0,
            offset: 0,
            received: 0,
            sequence: 0,
            first_at_ms: 0.0,
            block_offset: 0,
            block_at_ms: 0.0,
            state: State::Running,
        })
    }

    /// The settings.
    #[must_use]
    pub const fn settings(&self) -> &Settings {
        &self.settings
    }

    /// 16 kHz samples sent in frames so far.
    #[must_use]
    pub const fn sent(&self) -> u64 {
        self.offset
    }

    /// Input samples taken so far: the offset the next block must have.
    #[must_use]
    pub const fn received(&self) -> u64 {
        self.received
    }

    /// Frame buffers out with the sink.
    #[must_use]
    pub const fn buffered(&self) -> usize {
        self.pool.out()
    }

    /// Whether the capture has ended, stopped or failed.
    #[must_use]
    pub fn has_ended(&self) -> bool {
        self.state == State::Ended
    }

    /// Takes one block; `sink` receives every frame it completes.
    ///
    /// # Errors
    ///
    /// [`Code::Closed`] after the end; [`Code::InputGap`] when the block does not start where
    /// the last one ended; [`Code::BufferExhausted`] when the sink holds every buffer. Each
    /// names the first affected 16 kHz sample, and the capture ends.
    pub fn push(&mut self, block: Block<'_>, sink: &mut dyn FnMut(Frame)) -> Result<(), IsonError> {
        self.running()?;
        if block.offset != self.received {
            let message = format!(
                "input offset {} where {} was expected: {} input samples were lost",
                block.offset,
                self.received,
                block.offset.abs_diff(self.received)
            );
            return Err(self.end_with(IsonError::new(Code::InputGap, message)));
        }
        self.received = self
            .received
            .saturating_add(u64::try_from(block.samples.len()).unwrap_or(u64::MAX));
        self.block_offset = block.offset;
        self.block_at_ms = block.at_ms;
        let result = self.convert(block.samples, sink);
        result.map_err(|error| self.end_with(error))
    }

    /// Takes one block of PCM16, as [`Capture::push`].
    ///
    /// # Errors
    ///
    /// As [`Capture::push`].
    pub fn push_pcm16(
        &mut self,
        samples: &[i16],
        offset: u64,
        at_ms: f64,
        sink: &mut dyn FnMut(Frame),
    ) -> Result<(), IsonError> {
        let normalized: Vec<f32> = samples.iter().copied().map(pcm16_to_f32).collect();
        let block = Block {
            samples: &normalized,
            offset,
            at_ms,
        };
        self.push(block, sink)
    }

    /// Stops: flushes the resampler, sends the last (partial) frame, and returns the number of
    /// 16 kHz samples sent in all. A second call returns the same number.
    ///
    /// # Errors
    ///
    /// [`Code::BufferExhausted`] when no buffer is free for the last frame.
    pub fn stop(&mut self, sink: &mut dyn FnMut(Frame)) -> Result<u64, IsonError> {
        if self.state == State::Ended {
            return Ok(self.offset);
        }
        let mut tail = Vec::new();
        if let Some(resampler) = self.resampler.as_mut() {
            resampler.flush(&mut |sample| tail.push(sample));
        }
        let result = tail
            .iter()
            .try_for_each(|sample| self.take(*sample, sink))
            .map(|()| self.send(sink));
        self.state = State::Ended;
        result
            .map(|()| self.offset)
            .map_err(|error| error.at(self.offset))
    }

    /// Gives a frame's buffer back to the pool.
    ///
    /// # Errors
    ///
    /// [`Code::Protocol`] for a buffer of the wrong size or one too many; the capture ends.
    pub fn give_back(&mut self, buffer: Box<[i16]>) -> Result<(), IsonError> {
        match self.pool.give_back(buffer) {
            Ok(()) => Ok(()),
            Err(error) if self.state == State::Ended => Err(error.at(self.offset)),
            Err(error) => Err(self.end_with(error)),
        }
    }

    /// Ends the capture with an error the host met (a device that failed, a track that
    /// ended), naming the first sample not sent.
    pub fn fail(&mut self, error: IsonError) -> IsonError {
        self.end_with(error)
    }

    fn running(&self) -> Result<(), IsonError> {
        if self.state == State::Ended {
            return Err(IsonError::new(Code::Closed, "the capture has ended").at(self.offset));
        }
        Ok(())
    }

    fn end_with(&mut self, error: IsonError) -> IsonError {
        self.state = State::Ended;
        let offset = error.sample_offset.unwrap_or(self.offset);
        error.at(offset)
    }

    fn convert(&mut self, samples: &[f32], sink: &mut dyn FnMut(Frame)) -> Result<(), IsonError> {
        let Some(mut resampler) = self.resampler.take() else {
            return samples
                .iter()
                .try_for_each(|sample| self.take(*sample, sink));
        };
        let mut failure = None;
        let pushed = resampler.push(samples, &mut |sample| {
            if failure.is_none() {
                failure = self.take(sample, sink).err();
            }
        });
        self.resampler = Some(resampler);
        pushed?;
        failure.map_or(Ok(()), Err)
    }

    fn take(&mut self, sample: f32, sink: &mut dyn FnMut(Frame)) -> Result<(), IsonError> {
        if self.frame.is_none() {
            let buffer = self.pool.take().ok_or_else(|| {
                IsonError::new(
                    Code::BufferExhausted,
                    "every frame buffer is out with the sink: it fell behind the buffer",
                )
            })?;
            self.frame = Some(buffer);
            self.first_at_ms = self.clock_of_next();
        }
        if let Some(slot) = self
            .frame
            .as_mut()
            .and_then(|frame| frame.get_mut(self.filled))
        {
            *slot = pcm16(sample);
        }
        self.filled = self.filled.saturating_add(1);
        if self.filled == self.settings.frame_ms.samples() {
            self.send(sink);
        }
        Ok(())
    }

    /// The host clock of the next output sample, from the clock of the block that made it.
    #[allow(
        clippy::float_arithmetic,
        clippy::as_conversions,
        reason = "a clock estimate in milliseconds"
    )]
    fn clock_of_next(&self) -> f64 {
        let output = self.offset as f64 / f64::from(OUTPUT_RATE);
        let input = self.block_offset as f64 / f64::from(self.settings.input_rate);
        self.block_at_ms + 1000.0 * (output - input)
    }

    fn send(&mut self, sink: &mut dyn FnMut(Frame)) {
        let Some(pcm) = self.frame.take() else {
            return;
        };
        let samples = self.filled;
        let frame = Frame {
            sequence: self.sequence,
            sample_offset: self.offset,
            pcm,
            samples,
            partial: samples < self.settings.frame_ms.samples(),
            first_sample_at_ms: self.first_at_ms,
            buffered: self.pool.out(),
        };
        self.sequence = self.sequence.saturating_add(1);
        self.offset = self
            .offset
            .saturating_add(u64::try_from(samples).unwrap_or(u64::MAX));
        self.filled = 0;
        sink(frame);
    }
}
