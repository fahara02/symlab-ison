import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const python = join(here, "..", ".venv", "Scripts", "python.exe");
const script = join(here, "..", "asr", "local_whisper.py");

/**
 * Local ASR via faster-whisper (CTranslate2) — the same engine Hermes uses as its
 * default local provider, with Silero VAD filtering. Runs fully offline once the
 * model is cached. Returns {text, language, loadSeconds, transcribeSeconds, ...}.
 */
export function localWhisper(wavPath, { model = "base", language, threads, device, compute } = {}) {
  return new Promise((resolve, reject) => {
    const args = [script, wavPath, "--model", model];
    if (language) args.push("--language", language);
    if (threads) args.push("--threads", String(threads));
    if (device) args.push("--device", device);
    if (compute) args.push("--compute", compute);
    const child = spawn(python, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", d => { out += d; });
    child.stderr.on("data", d => { err += d; });
    child.on("error", reject);
    child.on("close", code => {
      if (code !== 0) return reject(new Error(`local_whisper exited ${code}: ${err.slice(-800)}`));
      try { resolve(JSON.parse(out)); }
      catch (e) { reject(new Error(`local_whisper bad JSON: ${e.message}; stderr: ${err.slice(-400)}`)); }
    });
  });
}
