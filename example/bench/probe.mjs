/**
 * Credential / endpoint probe: transcribe a 1.5 s sample with each configured
 * provider and print OK or the error. For Alibaba, try both the workspace
 * (token-plan) base URL and the international DashScope endpoint.
 *
 *   node bench/probe.mjs [--env ../.env]
 */
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnv, credentials, resolveAlibaba } from "../lib/env.mjs";
import { elevenlabs, dashscope, openrouter } from "../lib/asr-cloud.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const env = await loadEnv(opt("--env", process.env.SYMLAB_ENV ?? join(here, "..", ".env")));
const keys = credentials(env);
const wav = join(here, "..", "samples", "hyderabad.wav");

async function attempt(label, fn) {
  try {
    const run = await fn();
    console.log(`OK   ${label}: "${run.text}" (${run.totalSeconds.toFixed(2)}s)`);
    return true;
  } catch (error) {
    console.log(`FAIL ${label}: ${String(error.message ?? error).slice(0, 160)}`);
    return false;
  }
}

if (keys.elevenlabs) await attempt("elevenlabs scribe_v2", () => elevenlabs(wav, keys.elevenlabs, { language: "en" }));
else console.log("SKIP elevenlabs: no key");

if (keys.openrouter) await attempt("openrouter gemini-3.5-flash-lite", () => openrouter(wav, keys.openrouter, { model: "google/gemini-3.5-flash-lite", language: "en" }));
else console.log("SKIP openrouter: no key");

const alibaba = await resolveAlibaba(env);
if (alibaba) {
  await attempt(`alibaba ${alibaba.asrModel} (${alibaba.source})`, () => dashscope(wav, alibaba.apiKey, alibaba.baseUrl, { model: alibaba.asrModel, language: "en", compatible: alibaba.compatible }));
} else console.log("SKIP alibaba: no key");
