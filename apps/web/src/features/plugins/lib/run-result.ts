/**
 * Central outcome handling for plugin contributions triggered outside a plugin
 * surface (selection actions, palette commands): silent, toast, or open a
 * Dialog. Errors surface as a toast — a broken plugin must never take the
 * reader down with it.
 */
import {
  closePluginDialog,
  failPluginDialog,
  openPluginDialog,
  pluginDialogAtom,
  resolvePluginDialog,
} from "../state/plugin-dialog";
import { errorCode } from "@read-aware/core";
import { getDefaultStore } from "jotai";
import { showPluginFailureToast, showPluginToast } from "./plugin-toast";
import type { PluginText, PluginViewResult } from "./plugin-types";
import { composeWith, type PluginDraftTarget } from "./plugin-draft";
import { createLogger } from "@/platform/logger";
import { observePluginCallbackOwners, releasePluginCallbacks } from "../runtime/plugin-callback-wire";

const log = createLogger("plugins");

export async function runPluginContribution(
  pluginId: string,
  pluginName: PluginText,
  run: () => PluginViewResult | Promise<PluginViewResult>,
  options?: { presentation?: "dialog"; owner?: unknown; title?: PluginText; draft?: PluginDraftTarget },
): Promise<void> {
  try {
    observePluginCallbackOwners(options?.owner ?? run, () => {})();
  } catch (error) {
    log.warn("Contribution owner is unavailable", error);
    return;
  }
  const dialog = {
    pluginId,
    pluginName,
    title: options?.title,
    owner: options?.owner ?? run,
    draft: options?.draft,
  };
  const pendingDialogId = options?.presentation === "dialog" ? openPluginDialog({ ...dialog, view: null }) : null;
  let result: PluginViewResult;
  try {
    result = await run();
  } catch (error) {
    log.error(`contribution from "${pluginId}" failed`, error);
    // Retiring a Worker must not emit a late failure notification from its action.
    try {
      observePluginCallbackOwners(options?.owner ?? run, () => {})();
    } catch {
      return;
    }
    if (pendingDialogId) {
      // The user is looking at the dialog — fail it in place (with retry and
      // code-specific copy) instead of snapping it away for a corner toast.
      failPluginDialog(pendingDialogId, {
        code: errorCode(error),
        retry: () => void runPluginContribution(pluginId, pluginName, run, options),
      });
    } else {
      showPluginFailureToast(pluginName, error);
    }
    return;
  }
  if (pendingDialogId) {
    // Resolving after dismiss/replacement must not produce a toast or reopen UI.
    if (getDefaultStore().get(pluginDialogAtom)?.requestId !== pendingDialogId) {
      releasePluginCallbacks(result);
      return;
    }
  }
  try {
    observePluginCallbackOwners([options?.owner ?? run, result], () => {})();
  } catch (error) {
    log.warn("Contribution owner stopped before completion", error);
    releasePluginCallbacks(result);
    return;
  }
  if (!result) {
    if (pendingDialogId) closePluginDialog(pendingDialogId);
    return;
  }
  try {
    if (result.draft !== undefined) composeWith(options?.draft, result.draft);
    if (result.toast !== undefined) showPluginToast(result.toast);
  } catch (error) {
    log.warn("Plugin returned an invalid toast or draft", error);
    if (pendingDialogId) closePluginDialog(pendingDialogId);
    releasePluginCallbacks(result);
    showPluginFailureToast(pluginName, error);
    return;
  }
  if (result.view && result.draft === undefined) {
    const accepted = pendingDialogId
      ? resolvePluginDialog(pendingDialogId, result.view)
      : openPluginDialog({ ...dialog, view: result.view });
    releasePluginCallbacks(result, accepted ? result.view : undefined);
  } else if (pendingDialogId) {
    closePluginDialog(pendingDialogId);
    releasePluginCallbacks(result);
  } else {
    releasePluginCallbacks(result);
  }
}
