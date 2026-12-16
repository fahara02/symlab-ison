import { isIsonError, pcm16ToFloat32, prepareCapture, sampleRate } from "./dist/index.js";

const byId = (id) => document.getElementById(id);
const canvas = byId("waveform");
const frameRows = byId("frame-rows");
const eventLog = byId("event-log");
const pipeline = byId("pipeline");
const pageStarted = performance.now();

const WAVE_SAMPLES = 3200; // ~0.20 s at 16 kHz
const wave = new Float32Array(WAVE_SAMPLES);

let prepared = null;
let capture = null;
let source = null;
let sessionOpen = false;
let stopping = false;
let startedAt = 0;
let firstFrameMs = 0;
let frames = 0;
let partials = 0;
let totalSamples = 0;
let totalBytes = 0;
let lastFrame = null;

const refs = {
  prep: byId("prep-status"),
  start: byId("start-btn"),
  stop: byId("stop-btn"),
  pill: byId("status-pill"),
  title: byId("session-title"),
  source: byId("source-select"),
  frame: byId("frame-select"),
  buffer: byId("buffer-select"),
  rate: byId("stat-rate"),
  rateNote: byId("stat-rate-note"),
  frames: byId("stat-frames"),
  partials: byId("stat-partials"),
  samples: byId("stat-samples"),
  duration: byId("stat-duration"),
  first: byId("stat-first"),
  fps: byId("stat-fps"),
  bytes: byId("stat-bytes"),
  levelBar: byId("level-bar"),
  rms: byId("rms-value"),
  peak: byId("peak-value"),
  scopeEmpty: byId("scope-empty"),
  explanation: byId("explanation"),
  explainTitle: byId("explain-title"),
  explainBody: byId("explain-body"),
  factEvent: byId("fact-event"),
  factOffset: byId("fact-offset"),
  factSamples: byId("fact-samples"),
  factWorker: byId("fact-worker"),
  liveCode: byId("live-code"),
  copyCode: byId("copy-code"),
};

function setPill(text, state) {
  refs.pill.textContent = text;
  refs.pill.dataset.state = state;
}

function setTitle(text) {
  refs.title.textContent = text;
}

function setExplanation(tone, title, body) {
  refs.explanation.dataset.tone = tone;
  refs.explainTitle.textContent = title;
  refs.explainBody.textContent = body;
}

function setFacts(event, offset, samples, worker) {
  refs.factEvent.textContent = event;
  refs.factOffset.textContent = offset;
  refs.factSamples.textContent = samples;
  refs.factWorker.textContent = worker;
}

function logEvent(kind, message) {
  const empty = eventLog.querySelector(".log-empty");
  if (empty) empty.remove();
  const item = document.createElement("li");
  item.className = "log-item";
  item.dataset.kind = kind;
  const time = document.createElement("span");
  time.className = "log-time";
  time.textContent = `${Math.round(performance.now() - pageStarted)} ms`;
  const label = document.createElement("span");
  label.className = "log-kind";
  label.textContent = kind;
  const text = document.createElement("span");
  text.textContent = message;
  item.append(time, label, text);
  eventLog.prepend(item);
  while (eventLog.children.length > 120) eventLog.lastElementChild.remove();
}

function updateLiveCode() {
  const frameMs = refs.frame.value;
  const bufferMs = refs.buffer.value;
  refs.liveCode.textContent = `import { prepareCapture, pcm16ToFloat32 } from "@fhr-den/symlab-ison";

const prepared = prepareCapture(); // loads worklet + worker once
await prepared.ready;

const capture = await prepared.start(track, {
  frameMs: ${frameMs},      // ${frameMs === "10" ? "160" : "320"} samples per frame
  bufferMs: ${bufferMs},    // bounded buffer + backpressure
  onEvent(event) {
    if (event.type === "frame") {
      const samples = pcm16ToFloat32(event.pcm, event.samples);
      consume(samples, event.sampleOffset, event.sequence);
    }
    if (event.type === "end") console.log("drained", event.samples);
  },
});

await capture.stop(); // drains one final partial frame`;
}

function resetSessionView() {
  frames = 0;
  partials = 0;
  totalSamples = 0;
  totalBytes = 0;
  firstFrameMs = 0;
  startedAt = performance.now();
  lastFrame = null;
  wave.fill(0);
  frameRows.innerHTML =
    '<tr><td colspan="6" class="empty-row">No frames yet. Press Start to capture audio.</td></tr>';
  eventLog.innerHTML = '<li class="log-empty">Events will appear here.</li>';
  updateStats();
  refs.scopeEmpty.textContent = "Waiting for the first frame…";
  refs.rms.textContent = "0.000";
  refs.peak.textContent = "0.000";
  refs.levelBar.style.width = "0%";
  drawWave();
}

function updateStats() {
  const duration = totalSamples / sampleRate;
  const elapsed = startedAt ? (performance.now() - startedAt) / 1000 : 0;
  const fps = elapsed > 0 ? frames / elapsed : 0;
  refs.frames.textContent = String(frames);
  refs.partials.textContent = String(partials);
  refs.samples.textContent = totalSamples.toLocaleString();
  refs.duration.textContent = duration.toFixed(2);
  refs.bytes.textContent = totalBytes.toLocaleString();
  refs.first.textContent = firstFrameMs ? `${firstFrameMs.toFixed(1)} ms` : "—";
  refs.fps.textContent = fps ? fps.toFixed(1) : "—";
}

function appendWave(samples) {
  if (samples.length >= wave.length) {
    wave.set(samples.subarray(samples.length - wave.length));
    return;
  }
  wave.copyWithin(0, samples.length);
  wave.set(samples, wave.length - samples.length);
}

function drawWave() {
  const width = Math.max(240, Math.round(canvas.getBoundingClientRect().width || 920));
  const height = 190;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
  }
  const context = canvas.getContext("2d");
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  context.strokeStyle = "rgba(111, 229, 255, 0.18)";
  context.lineWidth = 1;
  context.beginPath();
  context.moveTo(0, height / 2);
  context.lineTo(width, height / 2);
  context.stroke();
  if (!lastFrame) return;
  context.strokeStyle = "#67e8ff";
  context.lineWidth = 1.6;
  context.beginPath();
  for (let x = 0; x < width; x++) {
    const index = Math.floor((x / Math.max(1, width - 1)) * (wave.length - 1));
    const value = wave[index] ?? 0;
    const y = height / 2 - value * (height * 0.38);
    if (x === 0) context.moveTo(x, y);
    else context.lineTo(x, y);
  }
  context.stroke();
}

function addFrameRow(event) {
  const empty = frameRows.querySelector(".empty-row");
  if (empty) empty.parentElement.remove();
  const row = document.createElement("tr");
  const workerMs =
    Number.isFinite(event.workerAtMs) && Number.isFinite(event.firstSampleAtMs)
      ? Math.max(0, event.workerAtMs - event.firstSampleAtMs).toFixed(1)
      : "—";
  const cells = [
    String(event.sequence),
    event.sampleOffset.toLocaleString(),
    String(event.samples),
    event.partial ? '<span class="badge yes">partial</span>' : '<span class="badge no">full</span>',
    (event.samples * 2).toLocaleString(),
    workerMs,
  ];
  cells.forEach((cell, index) => {
    const td = document.createElement("td");
    if (index === 3) td.innerHTML = cell;
    else td.textContent = cell;
    row.append(td);
  });
  frameRows.prepend(row);
  while (frameRows.children.length > 40) frameRows.lastElementChild.remove();
}

function handleFrame(event) {
  const samples = pcm16ToFloat32(event.pcm, event.samples);
  let sum = 0;
  let peak = 0;
  for (const sample of samples) {
    sum += sample * sample;
    peak = Math.max(peak, Math.abs(sample));
  }
  const rms = Math.sqrt(sum / Math.max(1, samples.length));
  appendWave(samples);
  lastFrame = event;
  drawWave();
  refs.scopeEmpty.textContent = `Frame #${event.sequence} · ${event.samples} samples · offset ${event.sampleOffset.toLocaleString()}`;
  refs.rms.textContent = rms.toFixed(3);
  refs.peak.textContent = peak.toFixed(3);
  refs.levelBar.style.width = `${Math.min(100, rms * 420)}%`;
  frames += 1;
  if (event.partial) partials += 1;
  totalSamples += event.samples;
  totalBytes += event.samples * 2;
  if (frames === 1) {
    firstFrameMs = performance.now() - startedAt;
    logEvent("first", `first frame after ${firstFrameMs.toFixed(1)} ms (${event.samples} samples)`);
  }
  updateStats();
  addFrameRow(event);
  setExplanation(
    "frame",
    `Frame #${event.sequence} delivered`,
    `The Worker transferred ${event.samples} samples (${event.samples * 2} bytes) at sample offset ${event.sampleOffset.toLocaleString()}. ${
      event.partial ? "This is the drained tail frame." : "Full frame: the next frame continues exactly where this one ends."
    }`,
  );
  setFacts(`frame #${event.sequence}`, event.sampleOffset.toLocaleString(), String(event.samples), `${event.workerAtMs.toFixed(1)}`);
  if (frames === 1 || frames % 25 === 0 || event.partial) {
    logEvent("frame", `#${event.sequence} · offset ${event.sampleOffset} · ${event.samples} samples · ${event.samples * 2} bytes${event.partial ? " · partial" : ""}`);
  }
}

function handleEvent(event) {
  if (event.type === "frame") {
    handleFrame(event);
    return;
  }
  if (event.type === "track") {
    logEvent("track", `track ${event.state}`);
    setExplanation("track", `Track ${event.state}`, `The caller-owned track reported ${event.state}. Ison does not stop or release the track.`);
    return;
  }
  if (event.type === "end") {
    logEvent("end", `end · ${event.samples} total samples drained`);
    refs.scopeEmpty.textContent = `End · ${event.samples.toLocaleString()} samples drained`;
    setExplanation(
      "end",
      "Drain complete",
      `Stop drained exactly one final tail and reported ${event.samples.toLocaleString()} total samples. The sink can now acknowledge, and Ison closes its own graph and Worker.`,
    );
    setFacts("end", event.samples.toLocaleString(), "—", "—");
    setPill("drained", "ready");
    setTitle("Session drained");
    return;
  }
  if (event.type === "error") {
    logEvent("error", `${event.message} at offset ${event.sampleOffset}`);
    setExplanation("error", "Capture fault", `${event.message} at sample offset ${event.sampleOffset}. The session settles after the terminal event.`);
    setFacts("error", String(event.sampleOffset), "—", "—");
    setPill("error", "error");
  }
}

async function createTestToneSource() {
  const context = new AudioContext();
  if (context.state === "suspended") await context.resume();
  const destination = context.createMediaStreamDestination();
  const master = context.createGain();
  master.gain.value = 0.2;
  const tones = [
    { freq: 180, gain: 0.55, type: "sine" },
    { freq: 360, gain: 0.22, type: "triangle" },
    { freq: 540, gain: 0.12, type: "sine" },
  ];
  const nodes = [];
  for (const tone of tones) {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = tone.type;
    oscillator.frequency.value = tone.freq;
    gain.gain.value = tone.gain;
    oscillator.connect(gain).connect(master);
    oscillator.start();
    nodes.push(oscillator);
  }
  const lfo = context.createOscillator();
  const lfoGain = context.createGain();
  lfo.frequency.value = 1.4;
  lfoGain.gain.value = 0.06;
  lfo.connect(lfoGain).connect(master.gain);
  lfo.start();
  nodes.push(lfo);
  const amplitude = context.createOscillator();
  const amplitudeGain = context.createGain();
  amplitude.frequency.value = 3.1;
  amplitudeGain.gain.value = 0.08;
  amplitude.connect(amplitudeGain).connect(master.gain);
  amplitude.start();
  nodes.push(amplitude);
  master.connect(destination);
  const track = destination.stream.getAudioTracks()[0];
  if (!track) throw new Error("Browser did not create a synthetic audio track");
  return {
    label: "built-in test tone",
    track,
    async dispose() {
      for (const node of nodes) {
        try {
          node.stop();
        } catch {
          // already stopped
        }
      }
      try {
        await context.close();
      } catch {
        // already closed
      }
    },
  };
}

async function createMicrophoneSource() {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser does not provide microphone capture");
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  const track = stream.getAudioTracks()[0];
  if (!track) throw new Error("No audio track was provided by the microphone");
  return {
    label: "live microphone",
    track,
    async dispose() {
      for (const item of stream.getTracks()) item.stop();
    },
  };
}

function armPreparation() {
  refs.start.disabled = true;
  refs.prep.textContent = "loading worklet + worker…";
  setPill("loading", "loading");
  try {
    prepared = prepareCapture({
      workerUrl: new URL("./dist/worker.js", import.meta.url),
      workletUrl: new URL("./dist/worklet.js", import.meta.url),
    });
  } catch (error) {
    refs.prep.textContent = `preparation failed: ${error.message}`;
    setPill("error", "error");
    logEvent("error", `prepareCapture: ${error.message}`);
    return;
  }
  const preparedAt = performance.now();
  prepared.ready.then(
    () => {
      const elapsed = performance.now() - preparedAt;
      refs.prep.textContent = `modules ready in ${elapsed.toFixed(0)} ms (no microphone opened)`;
      setPill("ready", "ready");
      setTitle("Ready to start");
      refs.start.disabled = false;
      logEvent("ready", `worklet + worker loaded in ${elapsed.toFixed(0)} ms`);
    },
    (error) => {
      const message = isIsonError(error) ? `${error.code}: ${error.message}` : String(error);
      refs.prep.textContent = `preparation failed: ${message}`;
      setPill("error", "error");
      setTitle("Preparation failed");
      logEvent("error", `preparation failed: ${message}`);
    },
  );
}

async function startSession() {
  if (sessionOpen || stopping || !prepared) return;
  const kind = refs.source.value;
  const frameMs = Number(refs.frame.value);
  const bufferMs = Number(refs.buffer.value);
  refs.start.disabled = true;
  refs.stop.disabled = true;
  refs.prep.textContent = "opening source…";
  setPill("starting", "loading");
  setTitle(`Starting ${kind === "mic" ? "microphone" : "test tone"}…`);
  resetSessionView();
  logEvent("start", `start requested · source=${kind} · frameMs=${frameMs} · bufferMs=${bufferMs}`);
  try {
    source = kind === "mic" ? await createMicrophoneSource() : await createTestToneSource();
    logEvent("track", `source ready: ${source.label}`);
    capture = await prepared.start(source.track, { frameMs, bufferMs, onEvent: handleEvent });
    sessionOpen = true;
    stopping = false;
    startedAt = performance.now();
    pipeline.dataset.state = "streaming";
    refs.rate.textContent = `${capture.contextRate.toLocaleString()} Hz`;
    refs.rateNote.textContent = capture.contextRate === sampleRate ? "native 16 kHz graph" : "device rate + resampler";
    setPill("capturing", "streaming");
    setTitle(`Capturing ${source.label}`);
    refs.prep.textContent = `capture ready · ${capture.contextRate} Hz · ${frameMs} ms frames`;
    refs.stop.disabled = false;
    setExplanation(
      "frame",
      "Capture started",
      `The graph is running at ${capture.contextRate} Hz. Every completed frame is delivered to onEvent with contiguous sample offsets.`,
    );
    setFacts("started", "0", "—", "—");
    logEvent("start", `capturing at ${capture.contextRate} Hz (${capture.contextRate === sampleRate ? "native" : "device fallback"})`);
    void capture.done.catch((error) => {
      if (stopping) return;
      logEvent("error", `capture failed: ${error.message}`);
      setExplanation("error", "Capture failed", error.message);
      setPill("error", "error");
      finishSession("error");
    });
  } catch (error) {
    const message = isIsonError(error) ? `${error.code}: ${error.message}` : String(error);
    logEvent("error", `start failed: ${message}`);
    setExplanation("error", "Could not start capture", message);
    setPill("error", "error");
    setTitle("Start failed");
    refs.prep.textContent = `start failed: ${message}`;
    await source?.dispose();
    source = null;
    capture = null;
    sessionOpen = false;
    pipeline.dataset.state = "idle";
    refs.stop.disabled = true;
    armPreparation();
  }
}

async function stopSession() {
  if (!capture || stopping) return;
  stopping = true;
  refs.stop.disabled = true;
  refs.start.disabled = true;
  setPill("draining", "loading");
  setTitle("Draining the tail…");
  logEvent("stop", "capture.stop() requested");
  try {
    await capture.stop();
    logEvent("stop", "capture.stop() resolved");
    finishSession("drained");
  } catch (error) {
    logEvent("error", `stop failed: ${error.message}`);
    setPill("error", "error");
    finishSession("error");
  }
}

function finishSession(reason) {
  if (!sessionOpen && !source) return;
  sessionOpen = false;
  stopping = false;
  capture = null;
  const oldSource = source;
  source = null;
  void oldSource?.dispose();
  pipeline.dataset.state = "idle";
  refs.stop.disabled = true;
  refs.start.disabled = true;
  if (reason === "drained") {
    setTitle("Session drained");
    refs.prep.textContent = "resources closed · preparing modules for the next run…";
  } else {
    setTitle("Session ended with a fault");
    refs.prep.textContent = "resources closed after fault · preparing again…";
  }
  updateStats();
  armPreparation();
}

function updateStartLabel() {
  refs.start.textContent = refs.source.value === "mic" ? "Start microphone" : "Start test tone";
}

refs.start.addEventListener("click", () => void startSession());
refs.stop.addEventListener("click", () => void stopSession());
refs.source.addEventListener("change", updateStartLabel);
refs.frame.addEventListener("change", updateLiveCode);
refs.buffer.addEventListener("change", updateLiveCode);
refs.copyCode.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(refs.liveCode.textContent ?? "");
    refs.copyCode.textContent = "Copied";
    setTimeout(() => {
      refs.copyCode.textContent = "Copy";
    }, 1200);
  } catch {
    refs.copyCode.textContent = "Select";
  }
});
window.addEventListener("resize", drawWave);
window.addEventListener("beforeunload", () => {
  if (!sessionOpen) prepared?.dispose();
  void source?.dispose();
});

updateStartLabel();
updateLiveCode();
resetSessionView();
armPreparation();
