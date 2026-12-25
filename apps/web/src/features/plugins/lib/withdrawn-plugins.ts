/**
 * The marketplace's withdrawn list (`withdrawn` in its registry.json): plugins
 * its keepers took down after a report. ReadAware neither installs nor runs
 * them, wherever their files came from. The last list fetched stays on this
 * device, so one that was withdrawn does not run again offline.
 */
import { localKV } from "@/platform/local-store";
import { versionNewer } from "./plugin-version";

const WITHDRAWN_KEY = "read-aware-plugins-withdrawn";

export type WithdrawnPlugin = {
  id: string;
  /** The last bad release: a newer one runs. Absent when every release is withdrawn. */
  through?: string;
};

/** Reads the registry's list; an entry without an id says nothing and is dropped. */
export function parseWithdrawnPlugins(raw: unknown): WithdrawnPlugin[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry: unknown): WithdrawnPlugin[] => {
    if (typeof entry !== "object" || entry === null) return [];
    const { id, through } = entry as Record<string, unknown>;
    if (typeof id !== "string" || !id) return [];
    return [{ id, ...(typeof through === "string" && through ? { through } : {}) }];
  });
}

export function rememberWithdrawnPlugins(withdrawn: WithdrawnPlugin[]): void {
  localKV.setItemAfterBackup(WITHDRAWN_KEY, JSON.stringify(withdrawn));
}

function rememberedWithdrawnPlugins(): WithdrawnPlugin[] {
  try {
    return parseWithdrawnPlugins(JSON.parse(localKV.getItem(WITHDRAWN_KEY) ?? "[]"));
  } catch {
    // Unreadable until the next fetch replaces it.
    return [];
  }
}

export function isPluginWithdrawn(
  plugin: { id: string; version: string },
  withdrawn: WithdrawnPlugin[] = rememberedWithdrawnPlugins(),
): boolean {
  return withdrawn.some(
    ({ id, through }) => id === plugin.id && (through === undefined || !versionNewer(plugin.version, through)),
  );
}
