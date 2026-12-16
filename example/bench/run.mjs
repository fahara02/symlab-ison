/**
 * Headless benchmark: replay benchmark recordings through the exact server-side
 * capture pipeline (paced 20 ms frames), then score every ASR provider on
 * accuracy (WER/CER vs the recorded reference) and latency (wall time, RTF).
 *
 *   node bench/run.mjs                 # local faster-whisper only (consent-safe)
 *   node bench/run.mjs --cloud         # + ElevenLabs / Alibaba / OpenRouter
 *   node bench/run.mjs --model small   # bigger local model
 *   node bench/run.mjs --lang en       # English only (bn deferred; corpus/en, corpus/bn)
 *   node bench/run.mjs --fast          # feed frames without real-time pacing
 *
 * Populate the corpus first: node bench/corpus.mjs
 */
import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import os from "node:os";
import { loadEnv, credentials, resolveAlibaba } from "../lib/env.mjs";
import { CapturePipeline } from "../lib/pipeline.mjs";
import { encodeWav, decodeWav, RATE } from "../lib/wav.mjs";
import { scoreRun, summarize, renderReport } from "../lib/report.mjs";
import { localWhisper } from "../lib/asr-local.mjs";
import { elevenlabs, dashscope, openrouter } from "../lib/asr-cloud.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const example = join(here, "..");
const args = process.argv.slice(2);
const flag = name => args.includes(name);
const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };

const env = await loadEnv(opt("--env", process.env.SYMLAB_ENV ?? join(example, ".env")));
const keys = credentials(env);
const alibaba = await resolveAlibaba(env);
const cloud = flag("--cloud");
const fast = flag("--fast");
const model = opt("--model", "small");
const device = opt("--device", "cpu");
const compute = opt("--compute", device === "cuda" ? "int8_float16" : "int8");
const lanes = opt("--providers", "local,elevenlabs,dashscope,openrouter").split(",").map(s => s.trim());
const lang = opt("--lang", "all");
if (!["all", "en", "bn"].includes(lang)) throw new Error(`--lang must be en, bn, or all (got ${lang})`);
const frameMs = 20;
const results = join(example, "results");
await mkdir(results, { recursive: true });

// ---- corpus (language-split folders; populate with bench/corpus.mjs) ------
const corpus = [];
for (const language of lang === "all" ? ["en", "bn"] : [lang]) {
  const dir = join(example, "corpus", language);
  if (!existsSync(dir)) throw new Error(`corpus/${language} missing — run: node bench/corpus.mjs`);
  for (const name of (await readdir(dir)).sort()) {
    if (!name.endsWith(".json")) continue;
    const meta = JSON.parse(await readFile(join(dir, name), "utf8"));
    if (!meta.file || !meta.reference) continue;
    corpus.push({ ...meta, wavPath: join(dir, meta.file) });
  }
}
if (!corpus.length) throw new Error(`No recordings in corpus/${lang}`);
console.log(`corpus: ${corpus.length} recordings (${lang}) — ${corpus.filter(c => c.group === "recorded").length} recorded, ${corpus.filter(c => c.group === "voa-indian-english").length} VOA samples`);
console.log(`providers: local faster-whisper ${model} (${device}/${compute})${cloud ? " + cloud (owner consent)" : " (cloud disabled; pass --cloud)"}; pacing: ${fast ? "fast" : "real-time 20 ms"}`);

// ---- run ----------------------------------------------------------------
const rows = [];
for (const item of corpus) {
  const pcm = decodeWav(await readFile(item.wavPath));
  const pipeline = new CapturePipeline({ frameMs });
  const frameBytes = frameMs * RATE / 1000 * 2;
  for (let offset = 0; offset < pcm.byteLength; offset += frameBytes) {
    pipeline.push(pcm.subarray(offset, offset + frameBytes));
    if (!fast && offset + frameBytes < pcm.byteLength) await sleep(frameMs);
  }
  const capture = pipeline.stop();
  if (capture.gaps) console.warn(`  !! ${item.id}: ${capture.gaps} unexpected frame sizes`);
  const wavPath = join(results, `replay-${String(item.id).slice(0, 8)}.wav`);
  await writeFile(wavPath, encodeWav(pipeline.pcm()));

  const runs = [];
  const score = run => scoreRun(item.reference, capture.seconds, run);
  process.stdout.write(`  ${String(item.id).slice(0, 8)} (${item.language}, ${capture.seconds.toFixed(1)}s) local…`);
  if (lanes.includes("local")) {
    try {
      const local = score(await localWhisper(wavPath, { model, language: item.language, device, compute }));
      runs.push(local);
      process.stdout.write(` WER ${(local.wer * 100).toFixed(1)}% in ${local.totalSeconds.toFixed(1)}s`);
    } catch (error) {
      runs.push({ provider: "local-faster-whisper", model, error: String(error.message ?? error) });
      process.stdout.write(` ERROR ${String(error.message ?? error).slice(0, 120)}`);
    }
  }
  if (cloud) {
    const jobs = [];
    if (lanes.includes("elevenlabs") && keys.elevenlabs) jobs.push(["elevenlabs", () => elevenlabs(wavPath, keys.elevenlabs, { language: item.language })]);
    if (lanes.includes("dashscope") && alibaba) jobs.push(["alibaba-dashscope", () => dashscope(wavPath, alibaba.apiKey, alibaba.baseUrl, { model: alibaba.asrModel, language: item.language, compatible: alibaba.compatible })]);
    if (lanes.includes("openrouter") && keys.openrouter) jobs.push(["openrouter", () => openrouter(wavPath, keys.openrouter, { language: item.language })]);
    for (const [name, job] of jobs) {
      process.stdout.write(` ${name}…`);
      try {
        const run = score(await job());
        runs.push(run);
        process.stdout.write(` WER ${(run.wer * 100).toFixed(1)}% in ${run.totalSeconds.toFixed(1)}s`);
      } catch (error) {
        runs.push({ provider: name, error: String(error.message ?? error) });
        process.stdout.write(` ERROR ${String(error.message ?? error).slice(0, 100)}`);
      }
    }
  }
  console.log("");
  rows.push({
    id: item.id, group: item.group, language: item.language, condition: item.condition ?? null,
    accent: item.accent ?? null, reference: item.reference, seconds: capture.seconds, capture, asr: runs,
  });
}

// ---- summary + report -----------------------------------------------------
const { summary, captureSummary } = summarize(rows);
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const modelTag = model.replace(/[\/\\:]/g, "-");
const jsonName = `benchmark-${lang}-${stamp}.json`;
const reportName = lang === "all" ? `report-${modelTag}.md` : `report-${lang}-${modelTag}.md`;
const report = {
  checkedAt: new Date().toISOString(),
  machine: { platform: process.platform, arch: process.arch, cpus: os.cpus().length, cpu: os.cpus()[0]?.model, node: process.version },
  config: { model, device, compute, cloud, pacing: fast ? "fast" : "real-time-20ms", frameMs, lang },
  consent: cloud ? "Owner authorized cloud runs for this benchmark on 2026-12-07 (overrides per-recording cloudAllowed=false)." : "Local only; no audio left the machine.",
  captureSummary, summary, rows,
};
await writeFile(join(results, jsonName), JSON.stringify(report, null, 2));
await writeFile(join(results, reportName), renderReport(report, jsonName));
const pct = value => value == null ? "—" : `${(value * 100).toFixed(1)}%`;
console.log(`\nsummary:`);
for (const s of summary) console.log(`  ${s.provider}: WER ${pct(s.wer)} · WER-ITN ${pct(s.werItn)} · latency ${s.latencySeconds == null ? "—" : s.latencySeconds.toFixed(2) + "s"} · RTF ${s.rtf == null ? "—" : s.rtf.toFixed(2) + "×"} (${s.n} ok, ${s.errors} errors)`);
console.log(`report: ${join(results, reportName)}`);
