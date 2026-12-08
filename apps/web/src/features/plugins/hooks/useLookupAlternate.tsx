import { BookOpenText } from "@phosphor-icons/react";
import { useAtomValue } from "jotai";
import { useSyncExternalStore, type ReactNode } from "react";
import { useTranslation } from "../../../i18n";
import { contributionText } from "../../../i18n/plugin-text";
import { actionEnabled, lookupEntryAction } from "../lib/plugin-action-state";
import { renderPluginIcon } from "../lib/plugin-icons";
import type { SelectionActionInput } from "../lib/plugin-types";
import {
  getLookupSource,
  rememberLookupSource,
  runPluginLookup,
  subscribeLookupSource,
  type LookupSource,
} from "../lib/lookup-source";
import { selectionActionsAtom } from "../state/plugin-store";

/** The reader's remembered lookup source (lib/lookup-source). */
export function useLookupSource(): LookupSource {
  return useSyncExternalStore(subscribeLookupSource, getLookupSource, getLookupSource);
}

/** A menu row that looks the passage up in the source not in use. */
export type LookupAlternate = {
  id: "lookup:plugin" | "lookup:system";
  label: string;
  renderIcon: (size: number) => ReactNode;
  run: () => void;
};

/**
 * The other dictionary for a menu that holds the Look up entry, or null where
 * there is no choice to make (no lookup plugin shown, or no system
 * dictionary). It switches the remembered source as it looks up. It is not an
 * arrangeable menu item: it follows the entry, in the menu's overflow.
 */
export function useLookupAlternate(
  input: SelectionActionInput | null,
  systemLookUp: (() => void) | null,
): LookupAlternate | null {
  const { t } = useTranslation("plugins");
  const source = useLookupSource();
  const action = lookupEntryAction(useAtomValue(selectionActionsAtom));
  if (!action || !actionEnabled(action) || !input || !systemLookUp) return null;
  if (source === "plugin") {
    return {
      id: "lookup:system",
      label: t("lookup.useSystemDictionary"),
      renderIcon: (size) => <BookOpenText size={size} weight="regular" aria-hidden="true" />,
      run: () => {
        rememberLookupSource("system");
        systemLookUp();
      },
    };
  }
  return {
    id: "lookup:plugin",
    label: t("lookup.usePlugin", { name: contributionText(action.pluginName) }),
    renderIcon: (size) => renderPluginIcon(action.icon, size),
    run: () => {
      rememberLookupSource("plugin");
      runPluginLookup(action, input, systemLookUp);
    },
  };
}
