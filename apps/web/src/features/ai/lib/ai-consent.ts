/**
 * Permission to send text to an AI service, asked on iPhone and iPad before
 * the first request to it (App Review 5.1.2(i): say what goes to which third
 * party, and get a yes first). Kept on this device, per service: choosing
 * another one asks again.
 *
 * `getAgentRuntime` has no runtime for a service without permission, so
 * nothing in the background sends anything; what the reader starts asks
 * through `requestAIConsent`.
 */
import { atom, getDefaultStore } from "jotai";
import { AppError, ERR_AI_CONSENT_REQUIRED } from "@read-aware/core";
import { isIOS, isTauri } from "@/platform/environment";
import { localKV } from "@/platform/local-store";
import { PROVIDER_LABELS, type AIConfig } from "./ai-config";

const CONSENT_KEY = "read-aware-ai-consent";

/** Who runs the models built-in AI offers (`SUBSCRIPTION_MODELS`). */
const BUILT_IN_SERVICE = "DeepSeek";

export type AIRecipient = {
  id: string;
  /** The service as the reader knows it: a company, or their own server's address. */
  service: string;
  /** Built-in AI goes through ReadAware's relay; everything else goes straight there. */
  viaReadAware: boolean;
};

export type AIConsentRequest = { recipient: AIRecipient; answer: (allowed: boolean) => void };

/** The question on screen (`AIConsentDialog`). */
export const aiConsentRequestAtom = atom<AIConsentRequest | null>(null);

export function aiRecipient(config: Pick<AIConfig, "provider" | "customBaseUrl">): AIRecipient {
  if (config.provider === "readaware") {
    return { id: `readaware:${BUILT_IN_SERVICE}`, service: BUILT_IN_SERVICE, viaReadAware: true };
  }
  if (config.provider === "custom") {
    const address = config.customBaseUrl?.trim() ?? "";
    const host = URL.canParse(address) ? new URL(address).host : address;
    return { id: `custom:${host}`, service: host, viaReadAware: false };
  }
  return { id: config.provider, service: PROVIDER_LABELS[config.provider], viaReadAware: false };
}

function allowedRecipients(): string[] {
  try {
    const stored: unknown = JSON.parse(localKV.getItem(CONSENT_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
  } catch {
    // Unreadable counts as never asked: the question comes again.
    return [];
  }
}

export function aiConsentMissing(config: Pick<AIConfig, "provider" | "customBaseUrl">): boolean {
  return isTauri() && isIOS() && !allowedRecipients().includes(aiRecipient(config).id);
}

let asking: { id: string; answered: Promise<boolean> } | null = null;

/**
 * Resolves once text may go to the configured service, asking when nobody has
 * yet; requests waiting for the same answer share one question. A no rejects
 * with `ai/consent-required`, and the next request asks again.
 */
export async function requestAIConsent(config: Pick<AIConfig, "provider" | "customBaseUrl">): Promise<void> {
  while (aiConsentMissing(config)) {
    const recipient = aiRecipient(config);
    if (asking && asking.id !== recipient.id) {
      await asking.answered;
      continue;
    }
    asking ??= { id: recipient.id, answered: ask(recipient) };
    if (!(await asking.answered))
      throw new AppError(ERR_AI_CONSENT_REQUIRED, `sending text to ${recipient.id} was not allowed`);
  }
}

function ask(recipient: AIRecipient): Promise<boolean> {
  const store = getDefaultStore();
  return new Promise<boolean>((resolve) => {
    store.set(aiConsentRequestAtom, { recipient, answer: resolve });
  }).then((allowed) => {
    store.set(aiConsentRequestAtom, null);
    asking = null;
    if (allowed) localKV.setItem(CONSENT_KEY, JSON.stringify([...allowedRecipients(), recipient.id]));
    return allowed;
  });
}
