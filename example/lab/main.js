/**
 * Cut a Record: Ison's frames become a groove, and the groove plays back from the captured bytes. The sink is a plain
 * onEvent callback on this page's thread, so freezing the page really does stall the sink.
 */
import { isIsonError, pcm16ToFloat32, prepareCapture, sampleRate } from "./dist/index.js";
import { startBand, startMicrophone } from "./band.js";
import { Disc, DISC_FRAMES, frameAngle } from "./disc.js";

const FRAME_SAMPLES = 320;

const byId = (id) => document.getElementById(id);
const cutButton = byId("cut");
const playButton = byId("play");
const saveButton = byId("save");
const finder = byId("finder");
const disc = new Disc(byId("disc"));
const stillness = matchMedia("(prefers-reduced-motion: reduce)");
const freezers = [...document.querySelectorAll("[data-freeze]")];

/** The record: one copy of the bytes of every frame, in order. */
let record = [];
let samplesCut = 0;
let gaps = 0;
let prepared;
let capture;
let source;
/** "idle", "starting", "cutting" or "stopping". */
let phase = "idle";
let askedAt = 0;
let froze = 0;
let turned = 0;
let marked;
let player;

const chosen = (name) => document.querySelector(`input[name="${name}"]:checked`).value;
const number = (value) => value.toLocaleString("en-GB");
const say = (text) => (byId("status").textContent = text);

// ---- Preparing: the worklet and the worker load before anyone presses the button ---------------------------------

function prepare() {
  prepared?.dispose();
  prepared = prepareCapture({
    workletUrl: new URL("./dist/worklet.js", import.meta.url),
    workerUrl: new URL("./dist/worker.js", import.meta.url),
    ...(chosen("rate") === "browser" ? { contextRate: sampleRate } : {}),
  });
  prepared.ready.catch((error) => {
    // A disposed capture rejects too; only the one now in use matters.
    if (!(isIsonError(error) && error.code === "RESOURCES_CLOSED")) say(explain(error));
  });
}

function explain(error) {
  if (error?.name === "NotAllowedError") return "The microphone was not allowed. The band needs no permission.";
  if (error?.name === "NotFoundError") return "No microphone was found. The band needs none.";
  return isIsonError(error) ? `${error.code}: ${error.message}.` : String(error);
}

// ---- Cutting -----------------------------------------------------------------------------------------------------

function onFrame(event) {
  if (event.sampleOffset !== samplesCut) gaps += 1;
  if (record.length === 0) byId("first").textContent = `${Math.round(performance.now() - askedAt)} ms`;
  // The buffer goes back to Ison's pool when this function returns, so the record keeps a copy of its own.
  const bytes = event.pcm.slice(0, event.samples * 2);
  disc.cut(record.length, pcm16ToFloat32(bytes), FRAME_SAMPLES);
  record.push({ bytes, offset: event.sampleOffset, sequence: event.sequence, partial: event.partial });
  samplesCut += event.samples;
  if (record.length >= DISC_FRAMES && phase === "cutting") void stop();
}

/** One line for a mark: where it is, and what it says. */
function describe(event) {
  const where = `${(event.atSample / sampleRate).toFixed(2)} s`;
  if (event.type === "deviceChange") return `${where}: new device, ${event.to.label || "unnamed"}, ${number(event.sampleRate)} Hz`;
  if (event.type === "micLost") return `${where}: microphone lost (${event.why})`;
  if (event.type === "gap") return `${where}: ${number(event.samples)} samples missing (${event.why})`;
  if (event.type === "processingForced") return `${where}: the browser forced ${event.which} on`;
  if (event.type === "hint") return `${where}: hint, ${event.kind}`;
  const on = ["echoCancellation", "noiseSuppression", "autoGainControl"].filter((name) => event[name]);
  return `${where}: processing on: ${on.join(", ") || "none"}`;
}

function onEvent(event) {
  if (event.type === "frame") onFrame(event);
  else if (event.type === "error") disc.scratch(event.sampleOffset / FRAME_SAMPLES);
  else if ("atSample" in event) {
    const line = document.createElement("li");
    line.textContent = describe(event);
    byId("marks").append(line);
  }
}

async function start() {
  stopPlayer();
  setPhase("starting");
  record = [];
  samplesCut = 0;
  gaps = 0;
  marked = undefined;
  turned = 0;
  disc.wipe();
  disc.title("", "");
  byId("marks").replaceChildren();
  byId("freeze-result").textContent = "Cutting. Freeze the page whenever you like.";
  try {
    source = chosen("source") === "mic" ? await startMicrophone() : await startBand(byId("heard").checked);
    askedAt = performance.now();
    capture = await prepared.start(source.track, { bufferMs: Number(chosen("buffer")), onEvent });
    capture.done.then(finish, fail);
    byId("rate-now").textContent =
      capture.contextRate === sampleRate
        ? "16,000 Hz, no conversion by Ison"
        : `${number(capture.contextRate)} Hz, resampled by Ison`;
    setPhase("cutting");
    say("Cutting. One turn of the disc is 90 frames.");
  } catch (error) {
    release();
    say(explain(error));
  }
}

async function stop() {
  if (phase !== "cutting") return;
  setPhase("stopping");
  await capture.stop().catch(() => undefined);
}

function release() {
  source?.dispose();
  source = undefined;
  capture = undefined;
  setPhase("idle");
  prepare();
}

function finish() {
  const last = record.at(-1);
  release();
  const seconds = (samplesCut / sampleRate).toFixed(1);
  disc.title(`${number(record.length)} frames`, `${seconds} seconds`);
  const tail = last?.partial
    ? ` The last frame was cut short at ${last.bytes.byteLength / 2} samples, and stop() still delivered it: it is the blue mark at the end.`
    : "";
  say(`Done: ${number(samplesCut)} samples, ${gaps === 0 ? "none missing" : `${gaps} gaps`}.${tail}`);
  if (!froze) byId("freeze-result").textContent = "Start cutting first, then freeze the page.";
}

function fail(error) {
  release();
  disc.title(`${number(record.length)} frames`, "scratched");
  if (samplesCut === 0) return say(explain(error));
  say(`The capture ended itself at sample ${number(samplesCut)}. Everything before that is on the disc.`);
  byId("freeze-result").textContent = froze
    ? `Scratched. The page was away for ${froze} ms and the buffer holds ${chosen("buffer")}. Ison stopped with ${error.code} at sample ${number(samplesCut)}, so you know exactly where the sound ends.`
    : error.code === "BUFFER_EXHAUSTED"
      ? `Scratched, and not by you: this page was too busy to take its frames for longer than ${chosen("buffer")} ms. Try a larger buffer.`
      : explain(error);
}

function setPhase(next) {
  phase = next;
  const cutting = next === "cutting";
  cutButton.textContent = cutting ? "Lift the needle" : "Lower the needle";
  cutButton.disabled = next === "starting" || next === "stopping";
  for (const button of freezers) button.disabled = !cutting;
  const done = next === "idle" && record.length > 0;
  playButton.disabled = !done;
  saveButton.disabled = !done;
  finder.disabled = !done;
  finder.max = String(Math.max(0, record.length - 1));
  for (const input of document.querySelectorAll('input[name="source"], input[name="rate"], input[name="buffer"]')) {
    input.disabled = next !== "idle";
  }
  if (done) inspect(Math.min(Math.floor(record.length / 2), record.length - 1), false);
}

// ---- Freezing the page: the sink is on this thread, so this stalls it for real -----------------------------------

function freeze(ms) {
  const before = record.length;
  froze = ms;
  byId("freeze-result").textContent = `Frozen for ${ms} ms…`;
  // Two frames, so that the sentence above is painted before the page stops.
  requestAnimationFrame(() =>
    setTimeout(() => {
      const until = performance.now() + ms;
      while (performance.now() < until);
      setTimeout(() => {
        if (phase !== "cutting") return;
        froze = 0;
        byId("freeze-result").textContent =
          `Survived. For ${ms} ms this page could do nothing, and the audio thread and the worker kept cutting. ` +
          `${record.length - before} frames arrived after it, ${gaps === 0 ? "with no sample missing" : `with ${gaps} gaps`}.`;
      }, 250);
    }, 30),
  );
}

// ---- Playing it back, from the bytes -----------------------------------------------------------------------------

function play() {
  if (player) {
    stopPlayer();
    return;
  }
  const context = new AudioContext();
  const buffer = context.createBuffer(1, Math.max(1, samplesCut), sampleRate);
  for (const { bytes, offset } of record) buffer.copyToChannel(pcm16ToFloat32(bytes), 0, offset);
  const sound = context.createBufferSource();
  sound.buffer = buffer;
  sound.connect(context.destination);
  sound.onended = stopPlayer;
  sound.start();
  player = { context, at: () => (context.currentTime * sampleRate) / FRAME_SAMPLES };
  playButton.textContent = "Stop";
}

function stopPlayer() {
  if (!player) return;
  void player.context.close();
  player = undefined;
  playButton.textContent = "Play it back";
}

function save() {
  const header = new DataView(new ArrayBuffer(44));
  const size = samplesCut * 2;
  const text = (at, word) => [...word].forEach((letter, index) => header.setUint8(at + index, letter.charCodeAt(0)));
  text(0, "RIFF");
  header.setUint32(4, 36 + size, true);
  text(8, "WAVEfmt ");
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, sampleRate, true);
  header.setUint32(28, sampleRate * 2, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  text(36, "data");
  header.setUint32(40, size, true);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([header, ...record.map(({ bytes }) => bytes)], { type: "audio/wav" }));
  link.download = "ison-record.wav";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

// ---- Reading the groove ------------------------------------------------------------------------------------------

function drawFrame(samples) {
  const canvas = byId("frame-wave");
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  const context = canvas.getContext("2d");
  context.scale(ratio, ratio);
  context.fillStyle = "#b9e4ec";
  const step = width / FRAME_SAMPLES;
  samples.forEach((sample, index) => {
    const tall = Math.max(1, Math.abs(sample) * height * 0.95);
    context.fillRect(index * step, height / 2 - (sample > 0 ? tall : 0), Math.max(1, step * 0.75), tall);
  });
}

function inspect(index, show = true) {
  const frame = record[index];
  if (!frame) return;
  marked = show ? index : undefined;
  finder.value = String(index);
  const bytes = [...new Uint8Array(frame.bytes, 0, Math.min(48, frame.bytes.byteLength))];
  byId("bytes").textContent = bytes.map((byte) => byte.toString(16).padStart(2, "0")).join(" ");
  byId("frame-name").textContent =
    `Frame ${number(frame.sequence)} starts at sample ${number(frame.offset)}, ` +
    `${(frame.offset / sampleRate).toFixed(2)} s in, and holds ${frame.bytes.byteLength / 2} samples.`;
  drawFrame(pcm16ToFloat32(frame.bytes));
}

// ---- Drawing -----------------------------------------------------------------------------------------------------

function draw() {
  let head;
  if (player) head = Math.min(player.at(), record.length);
  else if (phase === "cutting" || phase === "stopping") head = record.length;
  if (head !== undefined && !stillness.matches) {
    // The head stays at the right and the disc turns under it. Frames come in steps of 20 ms; this smooths the turn.
    const target = -head * frameAngle;
    turned += (target - turned) * 0.35;
  }
  disc.draw({ turned, head, marked });
  byId("frames").textContent = number(record.length);
  byId("samples").textContent = number(samplesCut);
  requestAnimationFrame(draw);
}

// ---- Wiring ------------------------------------------------------------------------------------------------------

cutButton.addEventListener("click", () => {
  froze = phase === "cutting" ? froze : 0;
  void (phase === "cutting" ? stop() : start());
});
playButton.addEventListener("click", play);
saveButton.addEventListener("click", save);
finder.addEventListener("input", () => inspect(Number(finder.value)));
byId("disc").addEventListener("click", (event) => {
  if (phase !== "idle" || player) return;
  const frame = disc.frameAt(event.clientX, event.clientY, turned);
  if (frame !== undefined) inspect(frame);
});
byId("heard").addEventListener("change", (event) => source?.setHeard(event.target.checked));
for (const button of freezers) button.addEventListener("click", () => freeze(Number(button.dataset.freeze)));
for (const input of document.querySelectorAll('input[name="rate"]')) input.addEventListener("change", prepare);
window.addEventListener("pagehide", () => source?.dispose());

prepare();
setPhase("idle");
draw();
