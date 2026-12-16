import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const host = "127.0.0.1";

function send(response, contentType, body) {
  response.setHeader("Content-Type", contentType);
  response.end(body);
}

export async function startBenchmarkServer({ site, voices, results }) {
  const port = Number(process.env.ISON_PORT ?? 47323);
  const origin = `http://${host}:${port}`;
  const headers = JSON.parse(await readFile(join(site, "headers.json"), "utf8"));
  const waveFiles = (await readdir(voices)).filter((file) => extname(file) === ".wav").sort();
  if (!waveFiles.length) throw new Error("No benchmark WAV files");
  const fingerprints = await Promise.all(
    waveFiles.map(async (file) =>
      createHash("sha256")
        .update(await readFile(join(voices, file)))
        .digest("hex"),
    ),
  );
  await mkdir(results, { recursive: true });
  let run = 0;

  const server = createServer(async (request, response) => {
    const url = new URL(request.url, origin);
    try {
      for (const [name, value] of Object.entries(headers)) response.setHeader(name, value);
      if (url.pathname === "/result" && request.method === "POST" && request.headers.origin === origin) {
        let body = "";
        for await (const bytes of request) {
          body += bytes;
          if (body.length > 65_536) throw new Error("Benchmark result is too large");
        }
        const result = JSON.parse(body);
        const file = join(results, `result-${Date.now()}-${++run}.json`);
        await writeFile(file, JSON.stringify(result, null, 2) + "\n");
        console.log(file);
        return send(response, "application/json", "{}");
      }
      if (request.method !== "GET") throw new Error("Unsupported method");
      if (url.pathname === "/fixtures.json") {
        return send(response, "application/json", JSON.stringify(fingerprints));
      }
      const audio = url.pathname.match(/^\/voice\/(\d+)\.wav$/);
      if (audio && waveFiles[Number(audio[1])]) {
        return send(response, "audio/wav", await readFile(join(voices, waveFiles[Number(audio[1])])));
      }
      if (url.pathname === "/") return send(response, "text/html", await readFile(join(site, "index.html")));
      if (url.pathname === "/icons/icon-192.png" || url.pathname === "/favicon.ico") {
        return send(response, "image/png", await readFile(join(site, "icons", "icon-192.png")));
      }
      if (url.pathname === "/pcm-tap.js" || /^\/assets\/[\w.-]+\.js$/.test(url.pathname)) {
        return send(response, "text/javascript", await readFile(join(site, url.pathname.slice(1))));
      }
      response.statusCode = 404;
      console.warn(`Benchmark route missing: ${url.pathname}`);
      response.end();
    } catch (error) {
      response.statusCode = 500;
      send(response, "text/plain", String(error));
    }
  });
  server.listen(port, host, () => console.log(`Compare ${waveFiles.length} voice recordings at ${origin}`));
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const site = fileURLToPath(new URL("./", import.meta.url));
  if (!process.env.ISON_VOICES) throw new Error("Set ISON_VOICES to the folder of benchmark WAV recordings");
  await startBenchmarkServer({ site, voices: resolve(process.env.ISON_VOICES), results: join(site, "results") });
}
