import { prepareCapture } from "/dist/index.js";

const $ = id => document.getElementById(id);
const prep = $("prep"), status = $("status"), live = $("live");
const startButton = $("start"), stopButton = $("stop"), referenceSelect = $("reference");

// Page-load preparation: modules load before any microphone gesture (Ison 1.1 API).
// Prepared captures are single-use, so re-arm after every session or failed start.
let prepared;
function arm() {
  const preparedAt = performance.now();
  prepared = prepareCapture();
  prepared.ready.then(
    () => {
      prep.textContent = `ready in ${Math.round(performance.now() - preparedAt)} ms (worklet + worker, no mic yet)`;
      startButton.disabled = false;
    },
    error => { prep.textContent = `failed: ${error.message}`; },
  );
}
arm();

// Optional reference scripts from the benchmark corpus for live WER scoring.
fetch("/references").then(r => r.json()).then(list => {
  for (const item of list) {
    const option = document.createElement("option");
    option.value = item.id;
    option.textContent = `${item.id.slice(0, 8)} · ${item.language} · ${item.condition ?? ""} · ${Math.round(item.seconds)}s`;
    option.dataset.reference = item.reference;
    option.dataset.language = item.language;
    referenceSelect.append(option);
  }
}).catch(() => {});

let ws, capture, track, frames = 0, firstFrameMs = 0, startedAt = 0;

function setLive(text) { live.textContent = text; }

startButton.addEventListener("click", async () => {
  startButton.disabled = true;
  status.textContent = "requesting microphone…";
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    track = stream.getAudioTracks()[0];
    ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/capture`);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error("WebSocket failed")); });
    ws.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.type === "result") showResult(message);
      if (message.type === "error") { status.textContent = `server error: ${message.message}`; }
    };
    const option = referenceSelect.selectedOptions[0];
    ws.send(JSON.stringify({
      type: "start",
      frameMs: 20,
      reference: option?.dataset.reference ?? null,
      language: option?.dataset.language ?? null,
    }));
    frames = 0;
    startedAt = performance.now();
    capture = await prepared.start(track, {
      onEvent(event) {
        if (event.type === "frame") {
          if (!frames) firstFrameMs = performance.now() - startedAt;
          frames++;
          // Synchronous sink contract: copy the valid prefix, queue to the socket.
          ws.send(event.pcm.slice(0, event.samples * 2));
          setLive(`graph ${capture?.contextRate ?? "…"} Hz · ${frames} frames · ${(frames * 20 / 1000).toFixed(1)}s · first frame ${Math.round(firstFrameMs)} ms`);
        } else if (event.type === "track") {
          status.textContent = `track ${event.state}`;
        } else if (event.type === "error") {
          status.textContent = `capture fault: ${event.message}`;
        }
      },
    });
    status.textContent = `capturing at ${capture.contextRate} Hz${capture.contextRate === 16000 ? " (native)" : " (device-rate conversion)"}`;
    stopButton.disabled = false;
    capture.done.catch(error => { status.textContent = `capture ended: ${error.message}`; cleanup(); });
  } catch (error) {
    status.textContent = `start failed: ${error.message}`;
    cleanup();
  }
});

stopButton.addEventListener("click", async () => {
  stopButton.disabled = true;
  status.textContent = "draining…";
  try {
    await capture.stop(); // drains the partial frame and closes the graph
    ws.send(JSON.stringify({ type: "stop" }));
    status.textContent = "transcribing…";
  } catch (error) {
    status.textContent = `stop failed: ${error.message}`;
    cleanup();
  }
});

function cleanup() {
  track?.stop(); // the caller owns the track
  track = undefined;
  capture = undefined;
  stopButton.disabled = true;
  startButton.disabled = true;
  arm(); // re-arm a fresh preparation for the next session
}

function showResult(message) {
  cleanup();
  ws?.close();
  status.textContent = "done";
  const c = message.capture;
  const rows = message.asr.map(run => {
    if (run.error) return `<tr><td>${run.provider}</td><td colspan="5">error: ${escapeHtml(run.error)}</td></tr>`;
    const pct = value => value == null ? "—" : `${(value * 100).toFixed(1)}%`;
    return `<tr>
      <td>${run.provider}<br><span class="muted">${run.model}</span></td>
      <td>${pct(run.wer)}</td><td>${pct(run.cer)}</td>
      <td>${run.totalSeconds.toFixed(2)}s</td><td>${run.rtf == null ? "—" : run.rtf.toFixed(2)}×</td>
      <td>${run.language ?? "—"}</td>
    </tr><tr><td colspan="6"><div class="transcript">${escapeHtml(run.text)}</div></td></tr>`;
  }).join("");
  $("results").innerHTML = `
    <p class="mono">capture: ${c.seconds.toFixed(2)}s · ${c.frames} frames · gaps ${c.gaps} ·
      interval p50 ${c.intervalP50Ms.toFixed(1)} ms / p95 ${c.intervalP95Ms.toFixed(1)} ms / max ${c.intervalMaxMs.toFixed(1)} ms ·
      drain ${c.drainMs.toFixed(0)} ms</p>
    <table>
      <tr><th>Provider</th><th>WER</th><th>CER</th><th>Latency</th><th>RTF</th><th>Lang</th></tr>
      ${rows}
    </table>
    ${message.reference ? `<p class="muted">Reference: ${escapeHtml(message.reference)}</p>` : ""}`;
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}
