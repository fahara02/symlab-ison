//! Records the default microphone for a few seconds to a 16 kHz WAV file.
//!
//! `cargo run -p ison-native --example record -- out.wav 5`

use std::io::Write;
use std::sync::{Arc, Mutex};

use ison_native::{Event, NativeCapture, Options};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut arguments = std::env::args().skip(1);
    let path = arguments.next().unwrap_or_else(|| "ison.wav".to_owned());
    let seconds: u64 = arguments
        .next()
        .and_then(|text| text.parse().ok())
        .unwrap_or(5);
    let sound = Arc::new(Mutex::new(Vec::<i16>::new()));
    let kept = Arc::clone(&sound);
    let capture = NativeCapture::start(Options::default(), move |event| {
        if let (Event::Frame(frame), Ok(mut all)) = (event, kept.lock()) {
            all.extend_from_slice(frame.sound());
        }
    })?;
    std::thread::sleep(std::time::Duration::from_secs(seconds));
    let total = capture.stop()?;
    let samples = sound.lock().map(|all| all.clone()).unwrap_or_default();
    let mut file = std::fs::File::create(&path)?;
    file.write_all(&wav_header(samples.len()))?;
    file.write_all(&ison_core::pcm16_to_le_bytes(&samples))?;
    std::io::stdout().write_all(format!("{total} samples to {path}\n").as_bytes())?;
    Ok(())
}

fn wav_header(samples: usize) -> Vec<u8> {
    let data = u32::try_from(samples * 2).unwrap_or(u32::MAX);
    let mut header = Vec::with_capacity(44);
    header.extend_from_slice(b"RIFF");
    header.extend_from_slice(&(36 + data).to_le_bytes());
    header.extend_from_slice(b"WAVEfmt ");
    header.extend_from_slice(&16_u32.to_le_bytes());
    header.extend_from_slice(&1_u16.to_le_bytes()); // PCM
    header.extend_from_slice(&1_u16.to_le_bytes()); // mono
    header.extend_from_slice(&16_000_u32.to_le_bytes());
    header.extend_from_slice(&32_000_u32.to_le_bytes());
    header.extend_from_slice(&2_u16.to_le_bytes());
    header.extend_from_slice(&16_u16.to_le_bytes());
    header.extend_from_slice(b"data");
    header.extend_from_slice(&data.to_le_bytes());
    header
}
