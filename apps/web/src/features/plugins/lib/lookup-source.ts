/**
 * The reader's one Look up entry, where two dictionaries could answer it: a
 * lookup-role plugin action (the first-party Dictionary, which writes an AI
 * entry and saves the word) and the operating system's dictionary (macOS,
 * iOS; platform/text-services). The plugin's action is the entry — its id is
 * the one users have arranged since before the system dictionary existed —
 * and the source it opens is the one the reader last chose, remembered on this
 * device (not roamed: the system dictionary exists on some devices only).
 *
 * The choice is made in two places: the plugin's dialog offers the system
 * dictionary beside its own answer, and, because the system dictionary is a
 * native panel the app cannot add a control to, the menu that holds the entry
 * offers the source not in use (see `useLookupAlternate`).
 */
import { localKV, onLocalKVChange } from "../../../platform/local-store";
import { createLogger } from "../../../platform/logger";
import { actionEnabled } from "./plugin-action-state";
import type { RegisteredSelectionAction, SelectionActionInput } from "./plugin-types";
import { runPluginContribution } from "./run-result";

const log = createLogger("plugins");

/** `plugin`: the lookup-role plugin action; `system`: the system dictionary. */
export type LookupSource = "plugin" | "system";

export const LOOKUP_SOURCE_KV_KEY = "read-aware-lookup-source";

export function getLookupSource(): LookupSource {
  return localKV.getItem(LOOKUP_SOURCE_KV_KEY) === "system" ? "system" : "plugin";
}

/** `useSyncExternalStore` subscription. */
export function subscribeLookupSource(onChange: () => void): () => void {
  return onLocalKVChange((key) => {
    if (key === LOOKUP_SOURCE_KV_KEY) onChange();
  });
}

/**
 * Remember the reader's choice. The lookup it accompanies has already run, so
 * a failed write is only a forgotten preference: local-store reports it
 * (`local-write-failed`) and the next lookup opens the previous source.
 */
export function rememberLookupSource(source: LookupSource): void {
  if (source === getLookupSource()) return;
  const write =
    source === "plugin"
      ? localKV.removeItemAsync(LOOKUP_SOURCE_KV_KEY)
      : localKV.setItemAsync(LOOKUP_SOURCE_KV_KEY, source);
  write.catch((error: unknown) => log.warn("could not remember the lookup source", error));
}

/** Run the plugin's lookup in its dialog, which offers the system dictionary
 *  (when there is one) as the other source. */
export function runPluginLookup(
  action: RegisteredSelectionAction,
  input: SelectionActionInput,
  systemLookUp: (() => void) | null,
): void {
  void runPluginContribution(action.pluginId, action.pluginName, () => action.run(input), {
    presentation: action.presentation,
    owner: action.run,
    lookup: systemLookUp
      ? {
          openSystem: () => {
            rememberLookupSource("system");
            systemLookUp();
          },
        }
      : undefined,
  });
}

/**
 * Run a plugin's selection action from any reader surface. A lookup-role
 * action is the Look up entry: with the system dictionary available
 * (`systemLookUp`), it opens the source last chosen. Every other action runs
 * as contributed.
 */
export function runSelectionAction(
  action: RegisteredSelectionAction,
  input: SelectionActionInput,
  systemLookUp: (() => void) | null,
): void {
  if (action.role === "lookup") {
    if (!actionEnabled(action)) return;
    if (systemLookUp && getLookupSource() === "system") {
      systemLookUp();
      return;
    }
    runPluginLookup(action, input, systemLookUp);
    return;
  }
  void runPluginContribution(action.pluginId, action.pluginName, () => action.run(input), {
    presentation: action.presentation,
    owner: action.run,
  });
}
