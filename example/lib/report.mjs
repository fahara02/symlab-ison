/**
 * Shared benchmark scoring + report rendering, used by bench/run.mjs (fresh runs)
 * and bench/rescore.mjs (recompute metrics from saved transcripts without
 * re-calling any provider).
 */
import { wer, cer, werItn, cerItn } from "./wer.mjs";

export function scoreRun(reference, seconds, run) {
  return {
    ...run,
    wer: wer(reference, run.text),
    cer: cer(reference, run.text),
    werItn: werItn(reference, run.text),
    cerItn: cerItn(reference, run.text),
    rtf: seconds ? run.totalSeconds / seconds : null,
  };
}

const mean = values => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

export function summarize(rows) {
  const providers = [...new Set(rows.flatMap(row => row.asr.map(run => run.provider)))];
  const summary = providers.map(provider => {
    const ok = row => row.asr.filter(run => run.provider === provider && !run.error);
    const errors = rows.flatMap(row => row.asr.filter(run => run.provider === provider && run.error)).length;
    const stats = subset => ({
      n: subset.length,
      wer: mean(subset.map(run => run.wer)),
      werItn: mean(subset.map(run => run.werItn)),
      cer: mean(subset.map(run => run.cer)),
      latencySeconds: mean(subset.map(run => run.totalSeconds)),
      rtf: mean(subset.map(run => run.rtf)),
    });
    const byLanguage = {}, byGroup = {};
    for (const language of [...new Set(rows.map(row => row.language))]) {
      byLanguage[language] = stats(rows.filter(row => row.language === language).flatMap(ok));
    }
    for (const group of [...new Set(rows.map(row => row.group))]) {
      byGroup[group] = stats(rows.filter(row => row.group === group).flatMap(ok));
    }
    return { provider, errors, ...stats(rows.flatMap(ok)), byLanguage, byGroup };
  });
  const captureSummary = {
    recordings: rows.length,
    totalSeconds: rows.reduce((a, row) => a + row.seconds, 0),
    gaps: rows.reduce((a, row) => a + row.capture.gaps, 0),
    intervalP95Ms: Math.max(...rows.map(row => row.capture.intervalP95Ms)),
    intervalMaxMs: Math.max(...rows.map(row => row.capture.intervalMaxMs)),
  };
  return { summary, captureSummary };
}

const pct = value => value == null ? "—" : `${(value * 100).toFixed(1)}%`;
const secs = value => value == null ? "—" : value.toFixed(2);
const rtf = value => value == null ? "—" : `${value.toFixed(2)}×`;

export function renderReport(report, jsonName) {
  const { summary, captureSummary, rows, config, machine } = report;
  const lang = config.lang ?? "all";
  const recorded = summary.filter(s => s.byGroup?.recorded?.n);
  const lines = [
    `# Ison example pipeline — ASR benchmark (${lang}, local: ${config.model})`,
    ``,
    `Checked ${report.checkedAt.slice(0, 10)} · ${machine.cpu} (${machine.cpus} threads) · Node ${machine.node} · local model: faster-whisper \`${config.model}\` ${config.compute ?? "int8"} ${(config.device ?? "cpu").toUpperCase()} + Silero VAD · pacing: ${config.pacing}`,
    ``,
    `Consent: ${report.consent}`,
    ``,
    `## Accuracy & latency (mean over ${rows.length} recordings)`,
    ``,
    `WER-ITN scores after digit→word normalization (fair to providers that emit "23.5" vs "twenty-three point five").`,
    ``,
    `| Provider | n | WER | WER-ITN | CER | Latency (s) | RTF | errors |`,
    `| --- | --- | --- | --- | --- | --- | --- | --- |`,
    ...summary.map(s => `| ${s.provider} | ${s.n} | ${pct(s.wer)} | ${pct(s.werItn)} | ${pct(s.cer)} | ${secs(s.latencySeconds)} | ${rtf(s.rtf)} | ${s.errors} |`),
    ``,
  ];
  if (recorded.length) {
    lines.push(
      `## recorded subset (full-sentence recordings — the meaningful accuracy signal)`,
      ``,
      `| Provider | n | WER | WER-ITN | Latency (s) | RTF |`,
      `| --- | --- | --- | --- | --- | --- |`,
      ...recorded.map(s => `| ${s.provider} | ${s.byGroup.recorded.n} | ${pct(s.byGroup.recorded.wer)} | ${pct(s.byGroup.recorded.werItn)} | ${secs(s.byGroup.recorded.latencySeconds)} | ${rtf(s.byGroup.recorded.rtf)} |`),
      ``,
    );
  }
  lines.push(
    `## Per language`,
    ``,
    `| Provider | Language | n | WER | WER-ITN | CER |`,
    `| --- | --- | --- | --- | --- | --- |`,
    ...summary.flatMap(s => Object.entries(s.byLanguage).map(([language, v]) => `| ${s.provider} | ${language} | ${v.n} | ${pct(v.wer)} | ${pct(v.werItn)} | ${pct(v.cer)} |`)),
    ``,
    `## Capture pipeline (replay through the server-side path)`,
    ``,
    `- recordings: ${captureSummary.recordings}, total audio ${captureSummary.totalSeconds.toFixed(1)}s`,
    `- frame-size anomalies (gaps): ${captureSummary.gaps}`,
    `- worst frame-interval p95: ${captureSummary.intervalP95Ms.toFixed(1)} ms, max: ${captureSummary.intervalMaxMs.toFixed(1)} ms (nominal ${config.frameMs} ms)`,
    ``,
    `## Notes`,
    ``,
    `- Raw WER penalizes inverse-text-normalization style: the number-dictation reference spells numbers out ("twenty-three point five") while some providers emit digits ("23.5"). WER-ITN normalizes digits to words on both sides; the residual gap there is genuine acoustic ambiguity (e.g. "230" vs "two thirty").`,
    `- Provider errors are recorded per recording above; a failed credential disables that lane, not the pipeline.`,
    `- VOA samples are 1–3 s single terms: accent smoke tests, not statistically meaningful WER samples — one wrong word swings them 50–100%.`,
    ``,
    `## Per recording`,
    ``,
    `| Recording | Lang | Seconds | Provider | WER | WER-ITN | CER | Latency (s) | RTF |`,
    `| --- | --- | --- | --- | --- | --- | --- | --- | --- |`,
    ...rows.flatMap(row => row.asr.map(run => run.error
      ? `| ${String(row.id).slice(0, 8)} | ${row.language} | ${row.seconds.toFixed(1)} | ${run.provider} | error | — | — | — | — |`
      : `| ${String(row.id).slice(0, 8)} | ${row.language} | ${row.seconds.toFixed(1)} | ${run.provider} | ${pct(run.wer)} | ${pct(run.werItn)} | ${pct(run.cer)} | ${secs(run.totalSeconds)} | ${rtf(run.rtf)} |`)),
    ``,
    `Full transcripts and segment timings: \`${jsonName}\`.`,
  );
  return lines.join("\n");
}