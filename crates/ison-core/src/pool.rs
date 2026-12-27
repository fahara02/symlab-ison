//! A fixed pool of frame buffers: the bound on how far a sink may fall behind.

use crate::error::{Code, IsonError};

/// Frame buffers made once; a capture takes one per frame and the sink gives it back.
#[derive(Debug)]
pub struct Pool {
    free: Vec<Box<[i16]>>,
    frame_samples: usize,
    slots: usize,
    out: usize,
}

impl Pool {
    /// A pool of `slots` buffers of `frame_samples` samples.
    #[must_use]
    pub fn new(frame_samples: usize, slots: usize) -> Pool {
        Pool {
            free: (0..slots)
                .map(|_| vec![0_i16; frame_samples].into_boxed_slice())
                .collect(),
            frame_samples,
            slots,
            out: 0,
        }
    }

    /// Buffers handed out and not yet given back.
    #[must_use]
    pub const fn out(&self) -> usize {
        self.out
    }

    /// Buffers in the pool.
    #[must_use]
    pub const fn slots(&self) -> usize {
        self.slots
    }

    /// Takes a buffer, or none when every buffer is out.
    pub fn take(&mut self) -> Option<Box<[i16]>> {
        let buffer = self.free.pop()?;
        self.out = self.out.saturating_add(1);
        Some(buffer)
    }

    /// Gives a buffer back.
    ///
    /// # Errors
    ///
    /// [`Code::Protocol`] for a buffer of the wrong size, or one more than was handed out; the
    /// pool is left as it was.
    pub fn give_back(&mut self, buffer: Box<[i16]>) -> Result<(), IsonError> {
        if buffer.len() != self.frame_samples {
            return Err(IsonError::new(
                Code::Protocol,
                format!(
                    "a buffer of {} samples came back; frames have {}",
                    buffer.len(),
                    self.frame_samples
                ),
            ));
        }
        let Some(out) = self.out.checked_sub(1) else {
            return Err(IsonError::new(
                Code::Protocol,
                "a buffer came back that was not handed out",
            ));
        };
        self.out = out;
        self.free.push(buffer);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_pool_refuses_strangers_and_never_grows() {
        let mut pool = Pool::new(320, 2);
        let first = pool.take().unwrap();
        assert_eq!(
            pool.give_back(vec![0; 10].into_boxed_slice())
                .unwrap_err()
                .code,
            Code::Protocol
        );
        pool.give_back(first).unwrap();
        let extra = vec![0_i16; 320].into_boxed_slice();
        assert_eq!(pool.give_back(extra).unwrap_err().code, Code::Protocol);
        assert!(pool.take().is_some() && pool.take().is_some() && pool.take().is_none());
    }
}
