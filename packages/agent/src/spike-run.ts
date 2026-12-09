/**
 * 独立跑 Phase 0 spike：在 packages/agent 下 `bun run spike [provider] [model]`。
 * key 解析顺序：`<PROVIDER>_API_KEY` 环境变量 → pi CLI 自己的 ~/.pi/agent/auth.json。
 * spike 结论落地后随 spike.ts 一起删除。
 */
import { readPiCliKey } from "./dev-key";
import { runPiSpike, type SpikeConfig } from "./spike";

const ENV_KEYS: Record<SpikeConfig["provider"], string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  "openai-codex": "OPENAI_CODEX_ACCESS_TOKEN",
  openrouter: "OPENROUTER_API_KEY",
  zai: "ZAI_API_KEY",
  "zai-coding-cn": "ZAI_CODING_CN_API_KEY",
  google: "GOOGLE_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  xai: "XAI_API_KEY",
  groq: "GROQ_API_KEY",
  mistral: "MISTRAL_API_KEY",
  moonshotai: "MOONSHOTAI_API_KEY",
  "ollama-cloud": "OLLAMA_API_KEY",
  "vercel-ai-gateway": "AI_GATEWAY_API_KEY",
};

const DEFAULT_MODELS: Record<SpikeConfig["provider"], string> = {
  anthropic: "claude-haiku-4-5",
  openai: "gpt-5-mini",
  "openai-codex": "gpt-5.6-luna",
  openrouter: "openai/gpt-5-mini",
  zai: "glm-5.2",
  "zai-coding-cn": "glm-5.2",
  google: "gemini-2.5-flash",
  deepseek: "deepseek-v4-flash",
  xai: "grok-3-fast",
  groq: "llama-3.1-8b-instant",
  mistral: "ministral-8b-latest",
  moonshotai: "kimi-k2-turbo-preview",
  "ollama-cloud": "deepseek-v4-flash:0731",
  "vercel-ai-gateway": "deepseek/deepseek-v4-flash-0731",
};

const provider = (process.argv[2] ?? "zai-coding-cn") as SpikeConfig["provider"];
if (!(provider in ENV_KEYS)) {
  console.error(`unknown provider "${provider}" — one of: ${Object.keys(ENV_KEYS).join(", ")}`);
  process.exit(1);
}
const model = process.argv[3] ?? DEFAULT_MODELS[provider];
const apiKey = process.env[ENV_KEYS[provider]] ?? readPiCliKey(provider) ?? "";
if (!apiKey) {
  console.error(`no API key for ${provider}: set ${ENV_KEYS[provider]} or log in via pi CLI`);
  process.exit(1);
}

const report = await runPiSpike({ provider, apiKey, model });
console.log("\n=== SPIKE REPORT ===");
console.log(JSON.stringify(report, null, 2));
