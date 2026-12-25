/**
 * Asking before the reader's text goes to an AI service, on iPhone and iPad:
 * the question, its answer kept per service on the device, and what runs
 * without one.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { getDefaultStore } from "jotai";
import { ERR_AI_CONSENT_REQUIRED } from "@read-aware/core";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { standInIPhone } from "@tests/helpers/ios-device";
import { localKV } from "@/platform/local-store";
import { aiConsentMissing, aiConsentRequestAtom, requestAIConsent } from "../lib/ai-consent";
import { AIConsentDialog } from "./AIConsentDialog";

let app: AppDom;
let leaveIPhone: () => void;
beforeEach(async () => {
  app = await installAppDom();
  leaveIPhone = standInIPhone();
  app.native.answer("set_kv", null).answer("delete_kv", null);
  await app.render(<AIConsentDialog />);
});
afterEach(async () => {
  await localKV.removeItemAsync("read-aware-ai-consent");
  getDefaultStore().set(aiConsentRequestAtom, null);
  leaveIPhone();
  await app.cleanup();
});

const anthropic = { provider: "anthropic" } as const;
/** Asks for a service; the result is what the request ends with: "allowed", or its error's code. */
async function ask(config: Parameters<typeof requestAIConsent>[0]) {
  let request!: Promise<string | undefined>;
  await act(async () => {
    request = requestAIConsent(config).then(
      () => "allowed",
      (error: { code?: string }) => error.code,
    );
  });
  return { ended: request };
}

test("the first request names the service and waits for a yes, which holds for that service alone", async () => {
  const first = await ask(anthropic);
  const second = await ask(anthropic);

  const dialog = await app.screen.findByRole("dialog");
  expect(dialog.textContent).toContain("Anthropic");
  expect(app.screen.getByRole("link").getAttribute("href")).toEndWith("/privacy");
  await app.user.click(app.screen.getByRole("button", { name: "Allow" }));

  // Two requests at once share the one question.
  expect([await first.ended, await second.ended]).toEqual(["allowed", "allowed"]);
  expect(aiConsentMissing(anthropic)).toBe(false);
  expect(aiConsentMissing({ provider: "openai" })).toBe(true);
  await eventually(() => expect(app.screen.queryByRole("dialog")).toBeNull());
  expect(await (await ask(anthropic)).ended).toBe("allowed");
});

test("a no refuses the request and is asked again next time", async () => {
  const refused = await ask(anthropic);
  await app.user.click(await app.screen.findByRole("button", { name: "Don't allow" }));
  expect(await refused.ended).toBe(ERR_AI_CONSENT_REQUIRED);
  expect(aiConsentMissing(anthropic)).toBe(true);

  const again = await ask(anthropic);
  await app.user.click(await app.screen.findByRole("button", { name: "Allow" }));
  expect(await again.ended).toBe("allowed");
});

test("built-in AI names who runs the model and that ReadAware's server passes it on", async () => {
  const request = await ask({ provider: "readaware" });
  const dialog = await app.screen.findByRole("dialog");
  expect(dialog.textContent).toContain("DeepSeek");
  expect(dialog.textContent).toContain("ReadAware");
  await app.user.click(app.screen.getByRole("button", { name: "Allow" }));
  await request.ended;
});

test("a custom endpoint is asked for by its address", async () => {
  const request = await ask({ provider: "custom", customBaseUrl: "https://llm.example.com/v1" });
  expect((await app.screen.findByRole("dialog")).textContent).toContain("llm.example.com");
  await app.user.click(app.screen.getByRole("button", { name: "Allow" }));
  await request.ended;
  expect(aiConsentMissing({ provider: "custom", customBaseUrl: "https://llm.example.com/other" })).toBe(false);
  expect(aiConsentMissing({ provider: "custom", customBaseUrl: "https://elsewhere.example.com" })).toBe(true);
});

test("other platforms never ask", async () => {
  leaveIPhone();
  expect(aiConsentMissing(anthropic)).toBe(false);
  expect(await (await ask(anthropic)).ended).toBe("allowed");
});
