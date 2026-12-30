/**
 * Writes the worker and the worklet as one file each, with no imports, after `tsc`.
 *
 *   npm run build
 *
 * Output: dist/assets/ison-worker.js and dist/assets/ison-worklet.js. The package's default URLs point at these, so
 * a bundler that emits a `new URL("…", import.meta.url)` file as it is (Vite and webpack do, for the worklet) still
 * gets a module that loads alone, and a host can copy the two files anywhere. The files `tsc` wrote beside them stay
 * as they are, for the tests and for hosts that serve the whole `dist/` folder.
 */
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const ASSETS = [
  ["worker.js", "ison-worker.js"],
  ["worklet.js", "ison-worklet.js"],
];

for (const [entry, name] of ASSETS) {
  await build({
    entryPoints: [join(dist, entry)],
    outfile: join(dist, "assets", name),
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    legalComments: "none",
    logLevel: "warning",
  });
}
console.log(`Ison assets bundled: ${ASSETS.map(([, name]) => `dist/assets/${name}`).join(", ")}`);
