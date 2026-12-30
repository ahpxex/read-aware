import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { JSDOM } from "jsdom";
import { createStore, Provider } from "jotai";
import { ToastProvider } from "@read-aware/ui";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost", pretendToBeVisual: true });
dom.window.matchMedia = ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
  dispatchEvent: () => false,
})) as typeof dom.window.matchMedia;
const globals = {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  localStorage: dom.window.localStorage,
  Element: dom.window.Element,
  HTMLElement: dom.window.HTMLElement,
  getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  IS_REACT_ACT_ENVIRONMENT: true,
};
const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
beforeAll(() => {
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
});
afterAll(() => {
  for (const [key, descriptor] of saved)
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  dom.window.close();
});

test("the panel opens on the saved model, and Test Connection tests the form without saving it", async () => {
  const aiConfig = await import("@/features/ai/lib/ai-config");
  const { hydrateSecrets } = await import("@/platform/secret-store");
  const { nativeConnectionTest } = await import("../lib/test-ai-connection");
  const { AIAdvancedGroup, AIConnectionGroup } = await import("./AIConfigPanel");
  const { useAISetup } = await import("../hooks/useAISetup");
  const ModelPage = () => {
    const setup = useAISetup();
    return createElement(
      "div",
      null,
      createElement(AIConnectionGroup, { setup }),
      createElement(AIAdvancedGroup, { setup }),
    );
  };
  const { initI18n } = await import("@/i18n");
  await initI18n("en");
  await hydrateSecrets();
  // A model the user chose, not the provider's default (none for Custom).
  aiConfig.saveAIConfig({
    provider: "custom",
    apiKey: "fixture-key",
    model: "chosen-model",
    customBaseUrl: "https://llm.example/v1",
  });
  const savedRecord = dom.window.localStorage.getItem(aiConfig.AI_CONFIG_KEY);
  const save = spyOn(aiConfig, "saveAIConfig");
  const run = spyOn(nativeConnectionTest, "run").mockResolvedValue("pong");

  const container = dom.window.document.createElement("div");
  dom.window.document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        createElement(Provider, { store: createStore() }, createElement(ToastProvider, null, createElement(ModelPage))),
      ),
    );
    // Mounting shows the saved choice; it is not reset to the provider default.
    const values = [...container.querySelectorAll("input")].map((input) => input.value);
    expect(values).toContain("chosen-model");

    const button = [...container.querySelectorAll("button")].find((node) => node.textContent === "Test Connection");
    expect(button?.disabled).toBe(false);
    await act(async () => {
      button!.click();
      await Bun.sleep(0);
    });
    await act(async () => Bun.sleep(0));

    // The test ran against the form's values...
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0]).toMatchObject({
      provider: "custom",
      apiKey: "fixture-key",
      model: "chosen-model",
      customBaseUrl: "https://llm.example/v1",
    });
    expect(container.querySelector("[role=status]")?.textContent).toContain("pong");
    await act(async () => root.unmount());
    // ...and neither testing nor closing an untouched form wrote the configuration.
    expect(save).not.toHaveBeenCalled();
    expect(dom.window.localStorage.getItem(aiConfig.AI_CONFIG_KEY)).toBe(savedRecord);
    expect(aiConfig.getAIConfig()?.model).toBe("chosen-model");
  } finally {
    save.mockRestore();
    run.mockRestore();
    container.remove();
  }
});
