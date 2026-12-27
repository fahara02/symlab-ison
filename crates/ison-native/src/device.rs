//! The device side: open an input stream and copy its samples, mixed to mono, into the ring.

use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, Sample, SampleFormat, SizedSample};
use ison_core::{Code, IsonError, MAX_INPUT_RATE, MIN_INPUT_RATE};
use rtrb::{Consumer, Producer, RingBuffer};

use crate::Options;

/// What the worker reads from.
pub struct Input {
    /// The device's sample rate.
    pub rate: u32,
    /// Mono samples from the device.
    pub ring: Consumer<f32>,
    /// Input samples the device delivered that found no room: the first lost one is at
    /// `taken` when this turns non-zero.
    pub lost: Arc<AtomicU64>,
    /// A device error, as text, once one happened.
    pub failed: Arc<std::sync::Mutex<Option<String>>>,
}

/// A started input stream.
pub struct Stream(cpal::Stream);

impl Stream {
    /// Starts the device.
    pub fn play(&self) -> Result<(), IsonError> {
        self.0.play().map_err(|error| {
            IsonError::new(
                Code::DeviceFailed,
                format!("the device did not start: {error}"),
            )
        })
    }
}

fn unavailable(what: impl std::fmt::Display) -> IsonError {
    IsonError::new(Code::DeviceUnavailable, what.to_string())
}

fn find(options: &Options) -> Result<cpal::Device, IsonError> {
    let host = cpal::default_host();
    let Some(wanted) = options.device.as_deref() else {
        return host
            .default_input_device()
            .ok_or_else(|| unavailable("there is no default input device"));
    };
    let devices = host.input_devices().map_err(unavailable)?;
    devices
        .into_iter()
        .find(|device| device_name(device).contains(wanted))
        .ok_or_else(|| unavailable(format!("no input device named like \"{wanted}\"")))
}

fn device_name(device: &cpal::Device) -> String {
    device
        .description()
        .map(|description| description.name().to_owned())
        .unwrap_or_default()
}

/// The input device names, the default first.
pub fn names() -> Result<Vec<String>, IsonError> {
    let host = cpal::default_host();
    let default = host
        .default_input_device()
        .map(|device| device_name(&device));
    let mut names: Vec<String> = host
        .input_devices()
        .map_err(unavailable)?
        .map(|device| device_name(&device))
        .collect();
    names.sort_by_key(|name| Some(name) != default.as_ref());
    Ok(names)
}

/// Opens the device; the stream is built, not started.
pub fn open(options: &Options) -> Result<(Stream, Input), IsonError> {
    let device = find(options)?;
    let config = device.default_input_config().map_err(|error| {
        IsonError::new(Code::UnsupportedFormat, format!("no input format: {error}"))
    })?;
    let rate = config.sample_rate();
    if !(MIN_INPUT_RATE..=MAX_INPUT_RATE).contains(&rate) {
        return Err(IsonError::new(
            Code::UnsupportedFormat,
            format!("the device runs at {rate} Hz"),
        ));
    }
    let ring_ms = if options.ring_ms == 0 {
        1_000
    } else {
        options.ring_ms
    };
    let capacity = usize::try_from(u64::from(rate) * u64::from(ring_ms) / 1_000).unwrap_or(48_000);
    let (producer, ring) = RingBuffer::new(capacity.max(1_024));
    let lost = Arc::new(AtomicU64::new(0));
    let failed = Arc::new(std::sync::Mutex::new(None));
    let channels = usize::from(config.channels()).max(1);
    let feed = Feed {
        producer,
        channels,
        lost: Arc::clone(&lost),
    };
    let stream = build(&device, &config, feed, Arc::clone(&failed))?;
    Ok((
        Stream(stream),
        Input {
            rate,
            ring,
            lost,
            failed,
        },
    ))
}

/// The device callback's state: it only mixes and copies.
struct Feed {
    producer: Producer<f32>,
    channels: usize,
    lost: Arc<AtomicU64>,
}

impl Feed {
    fn take<T: Sample>(&mut self, data: &[T])
    where
        f32: FromSample<T>,
    {
        let mut lost = 0_u64;
        for frame in data.chunks(self.channels) {
            let sum: f32 = frame.iter().map(|sample| f32::from_sample(*sample)).sum();
            #[allow(
                clippy::as_conversions,
                clippy::cast_precision_loss,
                reason = "at most 255 channels"
            )]
            let mono = sum / frame.len() as f32;
            if self.producer.push(mono).is_err() {
                lost = lost.saturating_add(1);
            }
        }
        if lost > 0 {
            let _before = self.lost.fetch_add(lost, Ordering::AcqRel);
        }
    }
}

#[allow(
    clippy::wildcard_enum_match_arm,
    reason = "cpal's SampleFormat is non_exhaustive: a format added later is refused, typed"
)]
fn build(
    device: &cpal::Device,
    config: &cpal::SupportedStreamConfig,
    feed: Feed,
    failed: Arc<std::sync::Mutex<Option<String>>>,
) -> Result<cpal::Stream, IsonError> {
    match config.sample_format() {
        SampleFormat::F32 => typed::<f32>(device, config, feed, failed),
        SampleFormat::I16 => typed::<i16>(device, config, feed, failed),
        SampleFormat::U16 => typed::<u16>(device, config, feed, failed),
        SampleFormat::I32 => typed::<i32>(device, config, feed, failed),
        SampleFormat::U8 => typed::<u8>(device, config, feed, failed),
        SampleFormat::F64 => typed::<f64>(device, config, feed, failed),
        other => Err(IsonError::new(
            Code::UnsupportedFormat,
            format!("the device gives {other:?} samples"),
        )),
    }
}

fn typed<T>(
    device: &cpal::Device,
    config: &cpal::SupportedStreamConfig,
    mut feed: Feed,
    failed: Arc<std::sync::Mutex<Option<String>>>,
) -> Result<cpal::Stream, IsonError>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    device
        .build_input_stream(
            config.config(),
            move |data: &[T], _: &cpal::InputCallbackInfo| feed.take(data),
            move |error| {
                if let Ok(mut slot) = failed.lock() {
                    let _first = slot.get_or_insert_with(|| error.to_string());
                }
            },
            None,
        )
        .map_err(|error| {
            IsonError::new(
                Code::DeviceFailed,
                format!("the device refused the stream: {error}"),
            )
        })
}
