import { describe, expect, test } from "bun:test";
import type {
  PluginContext,
  PluginLocalizedText,
  PluginSelectOption,
  PluginVoiceProvider,
} from "@read-aware/plugin-types";
import plugin from "../src/index";

type OptionsProvider = (values: Record<string, unknown>) => Promise<PluginSelectOption[]>;

/** Activates the plugin against a minimal fake host and captures what it registers. */
function activate(settings: Record<string, unknown>, fetchFn: (url: string) => Promise<Response>) {
  let provider: PluginVoiceProvider | undefined;
  const options = new Map<string, OptionsProvider>();
  const ctx = {
    locale: "en",
    services: {
      storage: { get: () => settings },
      secrets: { get: async () => "key" },
      network: { fetch: (url: string) => fetchFn(url) },
    },
    contributions: {
      voiceProviders: {
        register(registered: PluginVoiceProvider) {
          provider = registered;
          return { dispose() {} };
        },
      },
      settingsOptions: {
        register(fieldId: string, resolve: OptionsProvider) {
          options.set(fieldId, resolve);
          return { dispose() {} };
        },
      },
    },
  } as unknown as PluginContext;
  void plugin.activate(ctx);
  if (!provider) throw new Error("no voice provider registered");
  return { provider, options };
}

const unreachable = async (): Promise<Response> => {
  throw new Error("offline");
};

describe("tts registration copy", () => {
  test("the provider label is a bundle covering every app language", () => {
    const { provider } = activate({ vendor: "custom" }, unreachable);
    const label = provider.label as PluginLocalizedText;
    expect(label.default).toBe("TTS");
    expect(label.translations?.["zh-Hans"]).toBe("语音合成");
  });

  test("the voice label localizes the custom vendor and its fallback descriptor", async () => {
    const { provider } = activate({ vendor: "custom" }, unreachable);
    const [voice] = await provider.listVoices();
    if (!voice) throw new Error("no voice listed");
    const label = voice.label as PluginLocalizedText;
    expect(label.default).toBe("Custom endpoint · local");
    expect(label.translations?.ja).toBe("カスタムエンドポイント · ローカル");
  });

  test("a picked voice keeps the vendor's own name in every language", async () => {
    const { provider } = activate({ vendor: "openai", openaiVoice: "nova" }, unreachable);
    const [voice] = await provider.listVoices();
    if (!voice) throw new Error("no voice listed");
    const label = voice.label as PluginLocalizedText;
    expect(label.default).toBe("OpenAI · nova");
    expect(label.translations?.ru).toBe("OpenAI · nova");
  });

  test("a listed catalog opens with a localized default-voice entry", async () => {
    const { options } = activate({ vendor: "elevenlabs" }, async () =>
      Response.json({ voices: [{ voice_id: "r", name: "Rachel" }] }),
    );
    const resolve = options.get("elevenlabsVoice");
    if (!resolve) throw new Error("elevenlabsVoice options not registered");
    const [first, second] = await resolve({});
    if (!first) throw new Error("no options listed");
    expect(first.value).toBe("");
    expect((first.label as PluginLocalizedText).translations?.de).toBe("Standardstimme");
    expect(second).toEqual({ value: "r", label: "Rachel" });
  });
});
