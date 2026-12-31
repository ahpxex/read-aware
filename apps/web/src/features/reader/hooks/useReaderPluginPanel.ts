import { useMemo } from "react";
import { useAtomValue } from "jotai";
import {
  headerActionsAtom,
  isReaderPanelAction,
  pluginsReadyAtom,
  type RegisteredHeaderAction,
} from "@/features/plugins";

export type ReaderPluginPanel = {
  /** The header action's key. */
  id: string;
  /** Null while the plugins are still starting: the panel's place is kept, so the page lays out once. */
  action: RegisteredHeaderAction | null;
};

/** The plugin panel `id` names, or null once its plugin does not offer it (removed, disabled, hidden). */
export function useReaderPluginPanel(id: string | null | undefined): ReaderPluginPanel | null {
  const actions = useAtomValue(headerActionsAtom);
  const ready = useAtomValue(pluginsReadyAtom);
  const action = id ? (actions.find((entry) => entry.key === id && isReaderPanelAction(entry)) ?? null) : null;
  const open = action !== null || !ready;
  return useMemo(() => (id && open ? { id, action } : null), [id, action, open]);
}
