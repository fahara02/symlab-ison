/**
 * End-to-end smoke test against a running server (node server.mjs):
 * streams a real recording over the WebSocket exactly like the browser does,
 * then verifies the capture report and the local ASR result.
 *
 *   node bench/smoke.mjs [--port 8787] [--voices DIR]
 */
import { readFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { decodeWav, RATE } from "../lib/wav.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const port = Number(opt("--port", "8787"));
// English-first: prefer corpus/en (bench/corpus.mjs), fall back to the raw voices dir.
const corpusEn = join(here, "..", "corpus", "en");
const voices = opt("--voices", existsSync(corpusEn) ? corpusEn : "./voices/data/voice-benchmark");

const names = (await readdir(voices)).filter(name => name.endsWith(".json")).sort();
const meta = JSON.parse(await readFile(join(voices, names[0]), "utf8"));
const pcm = decodeWav(await readFile(join(voices, meta.file)));

const ws = new WebSocket(`ws://localhost:${port}/capture`);
await new Promise((resolve, reject) => { ws.on("open", resolve); ws.on("error", reject); });
const result = new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("No result within 120 s")), 120_000);
  ws.on("message", data => {
    const message = JSON.parse(data.toString());
    if (message.type === "result") { clearTimeout(timer); resolve(message); }
    if (message.type === "error") { clearTimeout(timer); reject(new Error(message.message)); }
  });
});
ws.send(JSON.stringify({ type: "start", frameMs: 20, reference: meta.reference, language: meta.language }));
const frameBytes = 20 * RATE / 1000 * 2;
for (let offset = 0; offset < pcm.byteLength; offset += frameBytes) {
  ws.send(pcm.subarray(offset, offset + frameBytes));
}
ws.send(JSON.stringify({ type: "stop" }));
const message = await result;
assert.equal(message.capture.samples, pcm.byteLength / 2, "All samples must arrive");
assert.equal(message.capture.gaps, 0, "No frame-size anomalies");
assert.ok(message.asr.length >= 1, "At least the local provider must run");
const local = message.asr.find(run => run.provider === "local-faster-whisper");
assert.ok(local && !local.error, `Local ASR must succeed: ${local?.error}`);
assert.ok(typeof local.wer === "number", "WER must be scored against the reference");
assert.ok(local.text.length > 0, "Transcript must be non-empty");
console.log(`smoke OK: ${meta.id.slice(0, 8)} · ${message.capture.samples} samples · gaps ${message.capture.gaps} · local WER ${(local.wer * 100).toFixed(1)}% · ${local.totalSeconds.toFixed(2)}s`);
console.log(`transcript: ${local.text.slice(0, 120)}…`);
ws.close();
