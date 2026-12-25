/**
 * The marketplace's withdrawn list (`withdrawn` in its registry.json): plugins
 * its keepers took down after a report. ReadAware neither installs nor runs
 * them, wherever their files came from. The newest list seen stays on this
 * device, so a withdrawn plugin does not run again offline, nor because a
 * mirror still serves an older registry: every change of the list raises its
 * `revision`, and a lower one is ignored.
 */
import { gt, valid } from "semver";
import { localKV } from "@/platform/local-store";

const WITHDRAWN_KEY = "read-aware-plugins-withdrawn";

export type WithdrawnPlugin = {
  id: string;
  /** The last bad release: a newer one runs. Absent when every release is withdrawn. */
  through?: string;
};

export type WithdrawnList = { revision: number; plugins: WithdrawnPlugin[] };

/** Null for a registry that carries no such list, which says nothing about any plugin. */
export function parseWithdrawnList(raw: unknown): WithdrawnList | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { revision, plugins } = raw as Record<string, unknown>;
  if (!Number.isSafeInteger(revision) || !Array.isArray(plugins)) return null;
  return {
    revision: revision as number,
    plugins: plugins.flatMap((entry: unknown): WithdrawnPlugin[] => {
      if (typeof entry !== "object" || entry === null) return [];
      const { id, through } = entry as Record<string, unknown>;
      if (typeof id !== "string" || !id) return [];
      return [{ id, ...(typeof through === "string" ? { through } : {}) }];
    }),
  };
}

function rememberedList(): WithdrawnList | null {
  try {
    return parseWithdrawnList(JSON.parse(localKV.getItem(WITHDRAWN_KEY) ?? "null"));
  } catch {
    // Unreadable until the next fetch replaces it.
    return null;
  }
}

/** The list that holds once `fetched` is known: it, or the newer one this device already has. */
export function newestWithdrawnList(fetched: WithdrawnList | null): WithdrawnList | null {
  const remembered = rememberedList();
  return fetched && (!remembered || fetched.revision >= remembered.revision) ? fetched : remembered;
}

export function rememberWithdrawnList(list: WithdrawnList): void {
  localKV.setItemAfterBackup(WITHDRAWN_KEY, JSON.stringify(list));
}

/** A release counts as past the last bad one only when both are exact versions that say so. */
export function isPluginWithdrawn(
  plugin: { id: string; version: string },
  list: WithdrawnList | null = rememberedList(),
): boolean {
  return (list?.plugins ?? []).some(
    ({ id, through }) =>
      id === plugin.id &&
      !(through !== undefined && valid(through) && valid(plugin.version) && gt(plugin.version, through)),
  );
}
