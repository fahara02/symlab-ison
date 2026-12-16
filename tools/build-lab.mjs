/**
 * Assembles the static Ison teaching lab for GitHub Pages.
 *
 *   npm run lab:build
 *
 * Output: site/ (example/lab + built dist/ modules + brand logo).
 * The page imports ./dist/index.js and passes ./dist/worklet.js and ./dist/worker.js URLs.
 */
import { cp, copyFile, mkdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const site = join(root, "site");
const lab = join(root, "example", "lab");

await rm(site, { recursive: true, force: true });
await mkdir(site, { recursive: true });
await cp(lab, site, { recursive: true });
await cp(join(root, "dist"), join(site, "dist"), { recursive: true });
await mkdir(join(site, "assets"), { recursive: true });
await copyFile(join(root, "assets", "logo.png"), join(site, "assets", "logo.png"));
console.log(`Ison lab site built at ${site}`);
