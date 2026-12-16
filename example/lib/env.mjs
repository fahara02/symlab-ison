import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/** Load KEY=VALUE lines from a .env file without printing or logging values. */
export async function loadEnv(path) {
  const env = {};
  let text;
  try { text = await readFile(path, "utf8"); }
  catch { return env; }
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    env[match[1]] = value;
  }
  return env;
}

/** Resolve the credential set for the benchmark. Never log the values. */
export function credentials(env) {
  return {
    openrouter: env.OPENROUTER_API_KEY || "",
    elevenlabs: env.ELEVENLABS_API_KEY || env.ELEVENLAB_API_KEY || "",
    dashscope: env.DASHSCOPE_API_KEY || env.QWEN_API_KEY || "",
    dashscopeBaseUrl: env.DASHSCOPE_BASE_URL || env.QWEN_BASE_URL || "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
  };
}

/** Read the bl CLI's active Bailian profile (token-plan credentials). */
export async function loadBlProfile(path) {
  try {
    const config = JSON.parse(await readFile(path ?? join(homedir(), ".bailian", "config.json"), "utf8"));
    const profile = config[config.active_config];
    if (!profile?.api_key || !profile?.base_url) return null;
    return {
      apiKey: profile.api_key,
      baseUrl: profile.base_url.replace(/\/$/, ""),
      asrModel: profile.default_speech_recognition_model || "qwen-audio-3.0-asr-flash",
    };
  } catch { return null; }
}

/**
 * Alibaba lane resolution. Prefer the bl CLI token-plan profile when configured;
 * otherwise fall back to .env keys on the OpenAI-compatible route.
 */
export async function resolveAlibaba(env) {
  const bl = await loadBlProfile();
  if (bl) return { ...bl, compatible: false, source: "bl-cli token-plan profile" };
  const keys = credentials(env);
  if (!keys.dashscope) return null;
  return { apiKey: keys.dashscope, baseUrl: keys.dashscopeBaseUrl, asrModel: "qwen3-asr-flash", compatible: true, source: ".env" };
}
