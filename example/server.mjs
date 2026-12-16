import { createServer } from "node:http";
import { readFile, mkdir, writeFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname, extname, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { loadEnv, credentials, resolveAlibaba } from "./lib/env.mjs";
import { CapturePipeline } from "./lib/pipeline.mjs";
import { encodeWav } from "./lib/wav.mjs";
import { wer, cer } from "./lib/wer.mjs";
import { localWhisper } from "./lib/asr-local.mjs";
import { elevenlabs, dashscope, openrouter } from "./lib/asr-cloud.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, ".."); // repository root — serve dist/ for the browser import
const args = process.argv.slice(2);
const flag = name => args.includes(name);
const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };

const env = await loadEnv(opt("--env", process.env.SYMLAB_ENV ?? join(here, ".env")));
const keys = credentials(env);
const alibaba = await resolveAlibaba(env);
const port = Number(opt("--port", "8787"));
const model = opt("--model", "small");
const device = opt("--device", "cpu");
const compute = opt("--compute", device === "cuda" ? "int8_float16" : "int8");
const cloud = flag("--cloud");
const voices = opt("--voices", process.env.SYMLAB_VOICES ?? join(here, "voices"));
const results = join(here, "results");
await mkdir(results, { recursive: true });

const mime = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".map": "application/json" };

async function serveFile(res, path) {
  try {
    const body = await readFile(path);
    res.writeHead(200, { "Content-Type": mime[extname(path)] ?? "application/octet-stream", "Cache-Control": "no-store" });
    res.end(body);
  } catch {
    res.writeHead(404).end("Not found");
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  if (url.pathname === "/references") {
    const list = [];
    // Prefer the language-split corpus (bench/corpus.mjs); fall back to the raw voices dir.
    const dirs = ["en", "bn"].map(l => join(here, "corpus", l)).filter(existsSync);
    const sources = dirs.length ? dirs : (existsSync(voices) ? [voices] : []);
    for (const dir of sources) {
      for (const name of await readdir(dir)) {
        if (!name.endsWith(".json")) continue;
        try {
          const meta = JSON.parse(await readFile(join(dir, name), "utf8"));
          list.push({ id: meta.id, language: meta.language, seconds: meta.seconds, reference: meta.reference, condition: meta.condition });
        } catch { /* skip non-metadata JSON */ }
      }
    }
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(list));
    return;
  }
  if (url.pathname.startsWith("/dist/")) {
    const path = normalize(join(root, url.pathname));
    if (!path.startsWith(join(root, "dist"))) return res.writeHead(403).end();
    return serveFile(res, path);
  }
  const path = url.pathname === "/" ? "/index.html" : url.pathname;
  const file = normalize(join(here, "public", path));
  if (!file.startsWith(join(here, "public"))) return res.writeHead(403).end();
  return serveFile(res, file);
});

const wss = new WebSocketServer({ server, path: "/capture" });
wss.on("connection", ws => {
  let pipeline, reference = null, language = null, frameMs = 20, busy = false;
  const safeSend = message => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message)); };
  ws.on("message", async (data, isBinary) => {
    try {
      if (isBinary) {
        if (!pipeline || busy) return;
        pipeline.push(data);
        return;
      }
      const message = JSON.parse(data.toString());
      if (message.type === "start") {
        frameMs = message.frameMs === 10 ? 10 : 20;
        reference = message.reference ?? null;
        language = message.language ?? null;
        pipeline = new CapturePipeline({ frameMs });
        safeSend({ type: "ready", frameMs });
      } else if (message.type === "stop" && pipeline && !busy) {
        busy = true;
        const capture = pipeline.stop();
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        const wavPath = join(results, `live-${stamp}.wav`);
        await writeFile(wavPath, encodeWav(pipeline.pcm()));
        const runs = [];
        const score = run => ({
          ...run,
          wer: reference ? wer(reference, run.text) : null,
          cer: reference ? cer(reference, run.text) : null,
          rtf: capture.seconds ? run.totalSeconds / capture.seconds : null,
        });
        try {
          runs.push(score(await localWhisper(wavPath, { model, language, device, compute })));
        } catch (error) {
          runs.push({ provider: "local-faster-whisper", model, error: String(error.message ?? error) });
        }
        if (cloud) {
          const jobs = [];
          if (keys.elevenlabs) jobs.push(elevenlabs(wavPath, keys.elevenlabs, { language }));
          if (alibaba) jobs.push(dashscope(wavPath, alibaba.apiKey, alibaba.baseUrl, { model: alibaba.asrModel, language, compatible: alibaba.compatible }));
          if (keys.openrouter) jobs.push(openrouter(wavPath, keys.openrouter, { language }));
          for (const settled of await Promise.allSettled(jobs)) {
            runs.push(settled.status === "fulfilled"
              ? score(settled.value)
              : { provider: "cloud", error: String(settled.reason?.message ?? settled.reason) });
          }
        }
        const result = { type: "result", capture, asr: runs, reference, wav: `results/${basename(wavPath)}` };
        await writeFile(join(results, `live-${stamp}.json`), JSON.stringify(result, null, 2));
        safeSend(result);
        busy = false;
      }
    } catch (error) {
      safeSend({ type: "error", message: String(error.message ?? error) });
      busy = false;
    }
  });
});

function basename(path) { return path.split(/[\\/]/).pop(); }

server.listen(port, () => {
  console.log(`Ison example pipeline on http://localhost:${port}`);
  console.log(`  local ASR: faster-whisper ${model} (${device}/${compute}, Silero VAD)`);
  console.log(`  cloud ASR: ${cloud ? "ENABLED (owner consent)" : "disabled — pass --cloud to enable"}`);
  console.log(`  keys present: ${Object.entries(keys).filter(([k, v]) => v && k !== "dashscopeBaseUrl").map(([k]) => k).join(", ") || "none"}`);
  console.log(`  alibaba lane: ${alibaba ? `${alibaba.asrModel} via ${alibaba.source}` : "no credentials"}`);
});
