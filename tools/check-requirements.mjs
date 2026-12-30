/**
 * Checks that every requirement in docs/requirements.md is covered by a test, and that tests cover only listed ones.
 *
 *   npm run check:requirements
 *
 * A test says what it covers in a comment: `// covers: REQ-ABC-001, REQ-ABC-002`. Tests are the files under `test/`
 * and the Rust files under `crates/`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const ID = /REQ-[A-Z]+-\d{3}/g;
const listed = new Set(
  readFileSync(join(root, "docs/requirements.md"), "utf8")
    .split(/\r?\n/)
    .filter((line) => line.startsWith("| REQ-"))
    .map((line) => line.slice(2).split(" ")[0]),
);

function filesUnder(folder, extensions) {
  return readdirSync(folder).flatMap((name) => {
    if (name === "node_modules" || name === "target") return [];
    const path = join(folder, name);
    if (statSync(path).isDirectory()) return filesUnder(path, extensions);
    return extensions.some((extension) => name.endsWith(extension)) ? [path] : [];
  });
}

const covered = new Map();
const problems = [];
for (const file of [...filesUnder(join(root, "test"), [".mjs", ".ts"]), ...filesUnder(join(root, "crates"), [".rs"])]) {
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const at = line.indexOf("// covers:");
    if (at < 0) continue;
    for (const id of line.slice(at).match(ID) ?? []) {
      if (!listed.has(id))
        problems.push(`${relative(root, file)} covers ${id}, which docs/requirements.md does not list`);
      covered.set(id, (covered.get(id) ?? 0) + 1);
    }
  }
}
for (const id of listed) if (!covered.has(id)) problems.push(`${id} is covered by no test`);

if (problems.length > 0) {
  console.error(`Requirement check failed:\n- ${problems.join("\n- ")}`);
  process.exitCode = 1;
} else {
  console.log(`Requirement check passed: ${listed.size} requirements, each covered.`);
}
