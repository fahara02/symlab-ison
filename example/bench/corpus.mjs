/**
 * Build the language-split corpus folders:
 *   corpus/en  — English recordings (recorded clips + VOA Indian English samples)
 *   corpus/bn  — Bengali recordings (recorded clips)
 *
 * Copies WAV + reference JSON from the local voices directory and the downloaded
 * samples. Idempotent. The corpus audio is owner-recorded and gitignored; this
 * script is the reproducible way to populate it.
 *
 *   node bench/corpus.mjs [--voices ../voices]
 */
import { readFile, readdir, mkdir, copyFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const example = join(here, "..");
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const voices = opt("--voices", process.env.SYMLAB_VOICES ?? join(example, "voices"));

const counts = { en: 0, bn: 0 };
async function place(meta, sourceDir, group) {
  const language = meta.language === "bn" ? "bn" : "en";
  const dest = join(example, "corpus", language);
  await mkdir(dest, { recursive: true });
  await copyFile(join(sourceDir, meta.file), join(dest, meta.file));
  await writeFile(join(dest, `${meta.id}.json`), JSON.stringify({ ...meta, group }, null, 2));
  counts[language]++;
}

for (const name of (await readdir(voices)).sort()) {
  if (!name.endsWith(".json")) continue;
  const meta = JSON.parse(await readFile(join(voices, name), "utf8"));
  if (!meta.file || !meta.reference) continue;
  await place(meta, voices, "recorded");
}
const samplesDir = join(example, "samples");
if (existsSync(samplesDir)) {
  for (const name of (await readdir(samplesDir)).sort()) {
    if (!name.endsWith(".json")) continue;
    const meta = JSON.parse(await readFile(join(samplesDir, name), "utf8"));
    if (!meta.file || !meta.reference) continue;
    await place(meta, samplesDir, "voa-indian-english");
  }
}
console.log(`corpus ready: en=${counts.en} bn=${counts.bn} → ${join(example, "corpus")}`);
