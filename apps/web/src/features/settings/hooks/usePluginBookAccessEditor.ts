import { useState } from "react";
import { createLogger } from "../../../platform/logger";
import { installedPluginBookAccess } from "../../plugins/lib/plugin-book-access";
import type { InstalledPlugin, PluginBookAccess } from "../../plugins/lib/plugin-types";
import { isValidPluginBookAccess, type PluginBookOption } from "../../plugins/components/PluginBookAccessSelector";
import { updatePluginBookAccess } from "../../plugins/runtime/plugin-host";

const log = createLogger("plugins");

export type PluginBookAccessUpdate = (pluginId: string, grant: PluginBookAccess) => Promise<void>;

function sameGrant(left: PluginBookAccess, right: PluginBookAccess): boolean {
  if (left.mode !== right.mode) return false;
  return left.mode !== "book" || left.bookId === (right as typeof left).bookId;
}

/**
 * Draft-then-save editing of one plugin's book grant on its settings page.
 * The grant is applied only on save: picking "one book" pre-selects a book,
 * and every applied change restarts the plugin, so applying each pick would
 * briefly grant the wrong book and restart it more than once. The draft
 * survives the restart; once the host publishes the saved grant the draft
 * matches it again and nothing is pending.
 */
export function usePluginBookAccessEditor(
  plugin: InstalledPlugin,
  books: readonly PluginBookOption[],
  update: PluginBookAccessUpdate = updatePluginBookAccess,
) {
  const saved = installedPluginBookAccess(plugin);
  const [draft, setDraft] = useState<PluginBookAccess>(saved);
  // The enforced grant the draft was last reconciled with. When the host
  // publishes a different one (another surface, a restore) and nothing was
  // being edited, the draft follows it instead of showing a phantom change.
  const [base, setBase] = useState<PluginBookAccess>(saved);
  if (!sameGrant(base, saved)) {
    setBase(saved);
    if (sameGrant(draft, base)) setDraft(saved);
  }
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const dirty = !sameGrant(draft, saved);
  const valid = isValidPluginBookAccess(draft, books);

  const change = (next: PluginBookAccess) => {
    setDraft(next);
    setFailed(false);
  };

  const save = async () => {
    if (busy || !dirty || !valid) return;
    setBusy(true);
    setFailed(false);
    try {
      await update(plugin.manifest.id, draft);
    } catch (error) {
      // The host has stopped the plugin and recorded the failure on it; the
      // draft stays so the user can retry or pick another scope.
      log.error("plugin book access update failed", error);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return {
    draft,
    change,
    save,
    /** Whether the draft differs from the grant the host enforces. */
    dirty,
    valid,
    busy,
    failed,
    legacy: (plugin.bookAccessSource ?? "legacy-domain") === "legacy-domain",
  };
}
