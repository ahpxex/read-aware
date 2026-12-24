import { useSyncExternalStore } from "react";
import { inspectInferenceAvailability } from "@/services/operation-availability";
import { onAppEvent } from "@/platform/app-events";
import { onLocalKVChange } from "@/platform/local-store";
import { onSecretCommit } from "@/platform/secret-store";
import { credentialReadFailure } from "../agent/account";
import { AI_CONFIG_KEY, getAIConfig } from "../lib/ai-config";

/**
 * Whether a message sent now has a connection to go to: a service, its key or
 * sign-in, and a model, by the same check the agent's tools and plugins get. A
 * key that is saved but could not be read is not a missing one; sending says
 * what is wrong with it.
 */
export function isAIConfigured(): boolean {
  const config = getAIConfig({ migrateLegacy: false });
  if (config && credentialReadFailure(config)) return true;
  return !inspectInferenceAvailability({ operation: "llm.infer", model: "smart" }, config).conditions.some(
    ({ state }) => state === "unconfigured",
  );
}

function subscribe(onChange: () => void): () => void {
  const stops = [
    onLocalKVChange((key) => {
      if (key === AI_CONFIG_KEY) onChange();
    }),
    // The provider keys, and the sync session the subscription signs in with.
    onSecretCommit(onChange),
    // A refused key write rolls back with no change notice but this one.
    onAppEvent("local-write-failed", ({ kind }) => {
      if (kind === "secret") onChange();
    }),
  ];
  return () => stops.forEach((stop) => stop());
}

/** `isAIConfigured`, following the connection settings as they change. */
export function useAIConfigured(): boolean {
  return useSyncExternalStore(subscribe, isAIConfigured, isAIConfigured);
}
