/**
 * The house band: one held note (an ison, as under a Byzantine chant) with a tune over it, synthesised in the page so
 * the lab needs no microphone and no audio files. It answers a live track, exactly as a microphone would.
 */

const BEAT = 0.56;
const HOLD = 146.83; // D3
/** [semitones above the held note, beats]; null is a breath. The tune is in Dorian. */
const TUNE = [
  [7, 2], [9, 1], [7, 1], [5, 1], [3, 1], [5, 2], [null, 1],
  [3, 1], [5, 1], [7, 2], [10, 1], [9, 1], [7, 2], [null, 1],
  [12, 2], [10, 1], [9, 1], [10, 1], [7, 2], [null, 1],
  [9, 1], [7, 1], [5, 1], [3, 1], [2, 2], [0, 1], [2, 1], [0, 4], [null, 2],
]; // prettier-ignore
/** The resonances of an open "ah": they make a plain sawtooth sound sung. */
const VOWEL = [
  [700, 8, 1],
  [1150, 10, 0.5],
  [2700, 12, 0.22],
];

function singer(context, output, level) {
  const voice = context.createOscillator();
  const breath = context.createGain();
  const vibrato = context.createOscillator();
  const depth = context.createGain();
  voice.type = "sawtooth";
  vibrato.frequency.value = 5.1;
  depth.gain.value = 0;
  vibrato.connect(depth).connect(voice.detune);
  breath.gain.value = 0;
  for (const [frequency, q, gain] of VOWEL) {
    const filter = context.createBiquadFilter();
    const amount = context.createGain();
    filter.type = "bandpass";
    filter.frequency.value = frequency;
    filter.Q.value = q;
    amount.gain.value = gain * level;
    voice.connect(filter).connect(amount).connect(breath);
  }
  breath.connect(output);
  voice.start();
  vibrato.start();
  return { pitch: voice.frequency, breath: breath.gain, depth: depth.gain };
}

function singTune(voice, start) {
  let at = start;
  for (let verse = 0; verse < 2; verse++) {
    for (const [step, beats] of TUNE) {
      const length = beats * BEAT;
      if (step === null) {
        voice.breath.setTargetAtTime(0, at, 0.06);
      } else {
        voice.pitch.setTargetAtTime(HOLD * 2 ** (step / 12), at, 0.035);
        voice.breath.setTargetAtTime(1, at, 0.05);
        voice.breath.setTargetAtTime(0.72, at + length * 0.6, 0.12);
        voice.depth.setTargetAtTime(beats > 1 ? 16 : 5, at + 0.2, 0.1);
      }
      at += length;
    }
  }
}

/** Starts the band. `dispose` ends it and its track; `setHeard` turns the loudspeakers on or off. */
export async function startBand(heard) {
  const context = new AudioContext();
  await context.resume();
  const mix = context.createGain();
  const speakers = context.createGain();
  const out = context.createMediaStreamDestination();
  mix.gain.value = 1.5;
  mix.connect(out);
  mix.connect(speakers).connect(context.destination);
  speakers.gain.value = heard ? 0.5 : 0;

  const start = context.currentTime + 0.15;
  for (const [ratio, level] of [
    [1, 1],
    [1.003, 0.8],
    [0.5, 0.7],
  ]) {
    const held = singer(context, mix, level);
    held.pitch.value = HOLD * ratio;
    held.breath.setTargetAtTime(0.5, start, 0.5);
  }
  const lead = singer(context, mix, 1.5);
  lead.pitch.value = HOLD;
  singTune(lead, start + 2 * BEAT);

  const [track] = out.stream.getAudioTracks();
  return {
    track,
    setHeard: (on) => speakers.gain.setTargetAtTime(on ? 0.5 : 0, context.currentTime, 0.03),
    dispose: () => {
      track.stop();
      void context.close();
    },
  };
}

/** Opens the microphone with the browser's voice processing off. The page owns the track, so the page stops it. */
export async function startMicrophone() {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  const [track] = stream.getAudioTracks();
  return { track, setHeard: () => undefined, dispose: () => track.stop() };
}
