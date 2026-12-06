import { readFile } from "node:fs/promises";
import { basename } from "node:path";

/**
 * Cloud ASR providers for the benchmark. API shapes verified against primary docs
 * on 7 December 2026 (see README sources). Each returns
 * {provider, model, text, language, totalSeconds, raw?}.
 */

async function timed(fn) {
  const t0 = performance.now();
  const result = await fn();
  return { ...result, totalSeconds: (performance.now() - t0) / 1000 };
}

async function expectJson(response, label) {
  const body = await response.text();
  if (!response.ok) throw new Error(`${label} HTTP ${response.status}: ${body.slice(0, 300)}`);
  try { return JSON.parse(body); }
  catch { throw new Error(`${label} returned non-JSON: ${body.slice(0, 200)}`); }
}

/** ElevenLabs Scribe v2 — POST /v1/speech-to-text, multipart file upload. */
export function elevenlabs(wavPath, apiKey, { model = "scribe_v2", language } = {}) {
  return timed(async () => {
    const bytes = await readFile(wavPath);
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: "audio/wav" }), basename(wavPath));
    form.append("model_id", model);
    form.append("timestamps_granularity", "word");
    if (language) form.append("language_code", language);
    const data = await expectJson(await fetch("https://api.elevenlabs.io/v1/speech-to-text", {
      method: "POST",
      headers: { "xi-api-key": apiKey },
      body: form,
    }), "elevenlabs");
    // Single-channel responses are flat; multi-channel responses use transcripts[].
    const transcript = Array.isArray(data.transcripts) ? data.transcripts[0] : data;
    return {
      provider: "elevenlabs",
      model,
      text: (transcript?.text ?? "").trim(),
      language: transcript?.language_code ?? null,
      words: transcript?.words?.length ?? 0,
    };
  });
}

/**
 * Alibaba ASR. Two routes:
 * - native (default): qwen-audio-3.0-asr-flash on the token-plan workspace,
 *   POST {base}/api/v1/services/aigc/multimodal-generation/generation with
 *   input.messages + parameters{format, sample_rate, language_hints}.
 * - compatible: qwen3-asr-flash on public DashScope, OpenAI-style chat
 *   completions with input_audio data URI + asr_options.
 */
export function dashscope(wavPath, apiKey, baseUrl, { model = "qwen-audio-3.0-asr-flash", language, compatible = false } = {}) {
  return timed(async () => {
    const bytes = await readFile(wavPath);
    const dataUri = `data:audio/wav;base64,${bytes.toString("base64")}`;
    const root = baseUrl.replace(/\/$/, "");
    let data;
    if (compatible) {
      const asrOptions = { enable_itn: true };
      if (language) asrOptions.language = language;
      data = await expectJson(await fetch(`${root}/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: [{ type: "input_audio", input_audio: { data: dataUri } }] }],
          stream: false,
          asr_options: asrOptions,
        }),
      }), "dashscope");
    } else {
      data = await expectJson(await fetch(`${root}/api/v1/services/aigc/multimodal-generation/generation`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          input: { messages: [{ role: "user", content: [{ type: "input_audio", input_audio: { data: dataUri } }] }] },
          parameters: { format: "wav", sample_rate: "16000", ...(language ? { language_hints: [language] } : {}) },
        }),
      }), "dashscope");
    }
    const message = data.choices?.[0]?.message;
    const text = compatible ? message?.content : (data.text ?? data.output?.text ?? data.output?.sentence?.text);
    return {
      provider: "alibaba-dashscope",
      model,
      text: (text ?? "").trim(),
      language: message?.annotations?.[0]?.language ?? null,
      usage: data.usage ?? null,
    };
  });
}

/** OpenRouter audio transcription — Responses API with input_audio (Gemini route). */
export function openrouter(wavPath, apiKey, { model = "google/gemini-3.5-flash-lite", language } = {}) {
  return timed(async () => {
    const bytes = await readFile(wavPath);
    const prompt = language
      ? `Transcribe this audio verbatim in its original language (${language}). Output only the transcript, no commentary.`
      : "Transcribe this audio verbatim in its original language. Output only the transcript, no commentary.";
    const data = await expectJson(await fetch("https://openrouter.ai/api/v1/responses", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        input: [{
          role: "user",
          content: [
            { type: "input_text", text: prompt },
            { type: "input_audio", input_audio: { data: bytes.toString("base64"), format: "wav" } },
          ],
        }],
      }),
    }), "openrouter");
    const text = (data.output ?? [])
      .flatMap(item => item.content ?? [])
      .filter(part => part.type === "output_text")
      .map(part => part.text)
      .join("")
      .trim();
    return { provider: "openrouter", model, text, language: null, usage: data.usage ?? null };
  });
}
