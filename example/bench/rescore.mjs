/**
 * Recompute accuracy metrics (WER/CER, ITN-normalized) and regenerate the report
 * from a saved benchmark JSON — without re-calling any ASR provider. Useful after
 * scoring changes; latency numbers are preserved from the original run.
 *
 *   node bench/rescore.mjs                       # latest benchmark-*.json
 *   node bench/rescore.mjs results/benchmark-en-….json
 */
import { readFile, writeFile, readdir } from "node:fs/promises";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { scoreRun, summarize, renderReport } from "../lib/report.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const results = join(here, "..", "results");
const args = process.argv.slice(2);

let file = args[0];
if (!file) {
  const names = (await readdir(results)).filter(n => n.startsWith("benchmark-") && n.endsWith(".json")).sort();
  if (!names.length) throw new Error("No benchmark JSON found in results/");
  file = join(results, names[names.length - 1]);
}
const report = JSON.parse(await readFile(file, "utf8"));
for (const row of report.rows) {
  row.asr = row.asr.map(run => run.error ? run : scoreRun(row.reference, row.seconds, run));
}
const { summary, captureSummary } = summarize(report.rows);
report.summary = summary;
report.captureSummary = captureSummary;
report.rescoredAt = new Date().toISOString();
await writeFile(file, JSON.stringify(report, null, 2));

const lang = report.config.lang ?? "all";
const modelTag = (report.config.model ?? "base").replace(/[\/\\:]/g, "-");
const reportName = lang === "all" ? `report-${modelTag}.md` : `report-${lang}-${modelTag}.md`;
await writeFile(join(results, reportName), renderReport(report, basename(file)));
const pct = value => value == null ? "—" : `${(value * 100).toFixed(1)}%`;
console.log(`rescored: ${basename(file)}`);
for (const s of summary) console.log(`  ${s.provider}: WER ${pct(s.wer)} · WER-ITN ${pct(s.werItn)} (Recorded: ${pct(s.byGroup?.recorded?.werItn)})`);
console.log(`report: ${join(results, reportName)}`);