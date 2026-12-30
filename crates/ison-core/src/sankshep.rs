//! Sankshep ("abridgement"): the optional compressed path, off by default and gated on a quality
//! measurement. Sankshep uses the Opus codec.
//!
//! The browser package encodes a finished part in its capture worker through WebCodecs. The
//! native capture does not encode: that would need libopus, which this crate does not link, so
//! native encoding is deferred and native captures stay PCM. What applies here is the vocabulary
//! and the policy, the same as the browser package's `chooseCodec`, so a native host decides per
//! part the same way.

/// The codec of a part.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Codec {
    /// 16 kHz mono PCM16: the default and the source of truth.
    Pcm16,
    /// Sankshep: Opus packets of one self-contained stream per part.
    Opus,
}

impl Codec {
    /// The codec's name on the wire: `"pcm"` or `"opus"`.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Codec::Pcm16 => "pcm",
            Codec::Opus => "opus",
        }
    }
}

/// Default backlog, in milliseconds of unconfirmed sound, from which the policy chooses Sankshep.
pub const SANKSHEP_BACKLOG_MS_DEFAULT: u64 = 10_000;

/// What the policy weighs at a part boundary.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SankshepView {
    /// The link to the hub is weak: down, slow to answer, or just come back.
    pub link_weak: bool,
    /// Milliseconds of sound kept on the device that the hub has not confirmed.
    pub backlog_ms: u64,
}

/// Where the policy's thresholds stand.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SankshepLimits {
    /// From this backlog on, parts go as Sankshep.
    pub backlog_ms: u64,
}

impl Default for SankshepLimits {
    fn default() -> SankshepLimits {
        SankshepLimits {
            backlog_ms: SANKSHEP_BACKLOG_MS_DEFAULT,
        }
    }
}

/// The default policy: Sankshep when the link is weak or the backlog has grown, PCM otherwise.
#[must_use]
pub const fn choose_codec(view: SankshepView, limits: SankshepLimits) -> Codec {
    if view.link_weak || view.backlog_ms >= limits.backlog_ms {
        Codec::Opus
    } else {
        Codec::Pcm16
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn view(link_weak: bool, backlog_ms: u64) -> SankshepView {
        SankshepView {
            link_weak,
            backlog_ms,
        }
    }

    // covers: REQ-SANKSHEP-006
    #[test]
    fn the_policy_chooses_sankshep_on_a_weak_link_or_a_grown_backlog() {
        let limits = SankshepLimits::default();
        assert_eq!(choose_codec(view(false, 0), limits), Codec::Pcm16);
        assert_eq!(choose_codec(view(true, 0), limits), Codec::Opus);
        assert_eq!(choose_codec(view(false, 9_999), limits), Codec::Pcm16);
        assert_eq!(choose_codec(view(false, 10_000), limits), Codec::Opus);
        let lower = SankshepLimits { backlog_ms: 2_000 };
        assert_eq!(choose_codec(view(false, 3_000), lower), Codec::Opus);
        assert_eq!(Codec::Pcm16.as_str(), "pcm");
        assert_eq!(Codec::Opus.as_str(), "opus");
    }
}
