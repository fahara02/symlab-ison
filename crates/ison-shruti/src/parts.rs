//! Cutting Ison's frames into a dictation's parts.

use std::collections::VecDeque;

use ison_core::{Frame, OUTPUT_RATE};
use shruti_core::{Command, Frame as SoundFrame, PartNo, SampleOffset, Samples};

use crate::detector::SpeechDetector;

/// Who decides where parts end.
pub enum Cutting {
    /// The host, with [`Parts::cut`] and [`Parts::discard`].
    ByHost,
    /// A speech detector: a part opens at the first voiced frame and is cut after `silence_ms`
    /// of frames without a voice.
    AtSilence {
        /// The detector.
        detector: Box<dyn SpeechDetector>,
        /// Silence that ends a part, in milliseconds.
        silence_ms: u32,
        /// Sound kept before the first voiced frame, in milliseconds, so the first sound of a
        /// word is not clipped.
        before_ms: u32,
    },
}

impl std::fmt::Debug for Cutting {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Cutting::ByHost => formatter.write_str("ByHost"),
            Cutting::AtSilence {
                silence_ms,
                before_ms,
                ..
            } => formatter
                .debug_struct("AtSilence")
                .field("silence_ms", silence_ms)
                .field("before_ms", before_ms)
                .finish_non_exhaustive(),
        }
    }
}

/// How parts are made.
#[derive(Debug)]
pub struct PartSettings {
    /// Who cuts.
    pub cutting: Cutting,
    /// A part is cut once it reaches this length, in milliseconds: keep it below the
    /// dictation's `part_ms_max` (30 s by default).
    pub part_ms_max: u32,
    /// The number of the first part.
    pub first_part: u32,
}

impl Default for PartSettings {
    fn default() -> PartSettings {
        PartSettings {
            cutting: Cutting::ByHost,
            part_ms_max: 28_000,
            first_part: 0,
        }
    }
}

#[derive(Clone, Copy, Debug)]
struct Open {
    part: PartNo,
    start: u64,
    length: u64,
    voiced: bool,
    silent_for: u64,
}

/// Turns frames into [`Command::Sound`] and [`Command::Cut`] commands.
#[derive(Debug)]
pub struct Parts {
    settings: PartSettings,
    next: u32,
    open: Option<Open>,
    before: VecDeque<(u64, Vec<i16>)>,
}

fn samples_of(ms: u32) -> u64 {
    u64::from(ms).saturating_mul(u64::from(OUTPUT_RATE)) / 1_000
}

fn length(sound: &[i16]) -> u64 {
    u64::try_from(sound.len()).unwrap_or(u64::MAX)
}

impl Parts {
    /// Parts made with these settings.
    #[must_use]
    pub fn new(settings: PartSettings) -> Parts {
        let next = settings.first_part;
        Parts {
            settings,
            next,
            open: None,
            before: VecDeque::new(),
        }
    }

    /// The part sound is going to, if one is open.
    #[must_use]
    pub fn open_part(&self) -> Option<PartNo> {
        self.open.map(|open| open.part)
    }

    /// Takes one frame; the commands it makes are added to `out`.
    pub fn frame(&mut self, frame: &Frame, out: &mut Vec<Command>) {
        let sound = frame.sound();
        let voiced = match &mut self.settings.cutting {
            Cutting::ByHost => true,
            Cutting::AtSilence { detector, .. } => detector.hears_voice(sound),
        };
        if self.open.is_none() && !self.ready_to_open(frame.sample_offset, sound, voiced) {
            return;
        }
        if self.open.is_none() {
            self.open_with_sound_before(frame.sample_offset, out);
        }
        self.add(frame.sample_offset, sound, out);
        self.after_frame(voiced, length(sound), out);
    }

    /// The host cuts the open part here; `voiced` says whether its speech detector heard a
    /// voice in it (say true when unknown). Nothing happens when no part is open.
    pub fn cut(&mut self, voiced: bool, out: &mut Vec<Command>) {
        if let Some(open) = self.open.take() {
            out.push(Command::Cut {
                part: open.part,
                part_start: SampleOffset(open.start),
                length: Samples(open.length),
                voiced,
            });
        }
    }

    /// The host drops the open part: it held no speech.
    pub fn discard(&mut self, out: &mut Vec<Command>) {
        if let Some(open) = self.open.take() {
            out.push(Command::Discard { part: open.part });
        }
    }

    /// With a detector: keeps silent frames as the sound before a part, and says whether this
    /// frame opens one.
    fn ready_to_open(&mut self, offset: u64, sound: &[i16], voiced: bool) -> bool {
        let Cutting::AtSilence { before_ms, .. } = &self.settings.cutting else {
            return true;
        };
        if voiced {
            return true;
        }
        let keep = samples_of(*before_ms);
        self.before.push_back((offset, sound.to_vec()));
        while self
            .before
            .iter()
            .map(|(_, kept)| length(kept))
            .sum::<u64>()
            > keep
        {
            let _oldest = self.before.pop_front();
        }
        false
    }

    fn open_with_sound_before(&mut self, offset: u64, out: &mut Vec<Command>) {
        let start = self.before.front().map_or(offset, |(first, _)| *first);
        self.open = Some(Open {
            part: PartNo(self.next),
            start,
            length: 0,
            voiced: false,
            silent_for: 0,
        });
        self.next = self.next.saturating_add(1);
        let before: Vec<(u64, Vec<i16>)> = self.before.drain(..).collect();
        for (at, sound) in before {
            self.add(at, &sound, out);
        }
    }

    fn add(&mut self, offset: u64, sound: &[i16], out: &mut Vec<Command>) {
        let Some(open) = self.open.as_mut() else {
            return;
        };
        out.push(Command::Sound(SoundFrame {
            part: open.part,
            part_start: SampleOffset(open.start),
            offset: Samples(offset.saturating_sub(open.start)),
            pcm: sound.to_vec(),
        }));
        open.length = offset
            .saturating_sub(open.start)
            .saturating_add(length(sound));
    }

    fn after_frame(&mut self, voiced: bool, samples: u64, out: &mut Vec<Command>) {
        let longest = samples_of(self.settings.part_ms_max);
        let silence = match &self.settings.cutting {
            Cutting::ByHost => None,
            Cutting::AtSilence { silence_ms, .. } => Some(samples_of(*silence_ms)),
        };
        let Some(open) = self.open.as_mut() else {
            return;
        };
        open.voiced |= voiced;
        open.silent_for = if voiced {
            0
        } else {
            open.silent_for.saturating_add(samples)
        };
        let heard = open.voiced;
        let quiet_long_enough = silence.is_some_and(|silence| open.silent_for >= silence);
        if open.length >= longest || quiet_long_enough {
            self.cut(heard, out);
        }
    }
}
