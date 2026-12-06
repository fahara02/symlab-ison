/**
 * Download short Indian English samples (Voice of America pronunciation guide,
 * public domain as US federal government material) from Wikimedia Commons and
 * decode them to 16 kHz mono WAV with PyAV. Reference text = the pronounced term.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const samples = join(here, "..", "samples");
const python = join(here, "..", ".venv", "Scripts", "python.exe");
const decoder = join(here, "..", "asr", "decode_audio.py");

const titles = [
  { title: "File:En-us-Bangaru Laxman from India pronunciation (Voice of America).ogg", term: "Bangaru Laxman" },
  { title: "File:En-us-Hyderabad from India pronunciation (Voice of America).ogg", term: "Hyderabad" },
  { title: "File:En-us-Karnataka from India pronunciation (Voice of America).ogg", term: "Karnataka" },
];

await mkdir(samples, { recursive: true });
const api = "https://commons.wikimedia.org/w/api.php";
const headers = { "user-agent": "ison-example-bench/1.0 (local research benchmark)" };

for (const { title, term } of titles) {
  const infoUrl = `${api}?action=query&titles=${encodeURIComponent(title)}&prop=imageinfo&iiprop=url|extmetadata&format=json`;
  const info = await (await fetch(infoUrl, { headers })).json();
  const page = Object.values(info.query.pages)[0];
  const url = page.imageinfo?.[0]?.url;
  if (!url) throw new Error(`No file URL for ${title}`);
  const slug = term.toLowerCase().replace(/\s+/g, "-");
  const oggPath = join(samples, `${slug}.ogg`);
  const wavPath = join(samples, `${slug}.wav`);
  const bytes = Buffer.from(await (await fetch(url, { headers })).arrayBuffer());
  await writeFile(oggPath, bytes);
  await new Promise((resolve, reject) => {
    const child = spawn(python, [decoder, oggPath, wavPath], { stdio: "inherit" });
    child.on("error", reject);
    child.on("close", code => code === 0 ? resolve() : reject(new Error(`decode exited ${code}`)));
  });
  await writeFile(join(samples, `${slug}.json`), JSON.stringify({
    id: `voa-${slug}`,
    file: `${slug}.wav`,
    language: "en",
    accent: "Indian English (VOA pronunciation guide)",
    reference: term,
    source: url,
    commonsPage: `https://commons.wikimedia.org/wiki/${encodeURIComponent(title)}`,
    license: "Public domain (Voice of America, US federal government material)",
    downloadedAt: new Date().toISOString(),
  }, null, 2));
  console.log(`sample ready: ${term}`);
}
