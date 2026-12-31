/** The view a plugin's action opens as a modal dialog. */
import { atom, getDefaultStore, type Getter, type Setter } from "jotai";
import { createLogger } from "@/platform/logger";
import type { PluginDraftTarget } from "../lib/plugin-draft";
import type { PluginText, PluginView } from "../lib/plugin-types";
import { observePluginCallbackOwners, releasePluginCallbacks } from "../runtime/plugin-callback-wire";

const store = getDefaultStore();

/**
 * A view a plugin action asked to open as a modal Dialog (the reader-side
 * container for selection-action results and palette commands). One at a time;
 * the host component consumes and clears it.
 */
export type PluginDialogRequest = {
  requestId: string;
  pluginId: string;
  pluginName: PluginText;
  /** What the dialog is headed with instead of the plugin's name: the action the reader chose, where it has a name of its own. */
  title?: PluginText;
  /** Null while the contribution is still resolving its host-rendered view. */
  view: PluginView | null;
  /** Where the words go that the view answers with, opened from a message field. */
  draft?: PluginDraftTarget;
  /** Original registered callback, not the host closure wrapping its inputs. */
  owner?: unknown;
  /**
   * The contribution failed: the dialog renders an in-place error state
   * (localized via the failure's stable `code` when it carries one) with a
   * retry, instead of vanishing into a corner toast. Raw error text is
   * logged at the catch site, never stored here.
   */
  failure?: { code?: string; retry?: () => void };
};

const pluginDialogStateAtom = atom<PluginDialogRequest | null>(null);
const dialogOwnerWatches = new WeakMap<PluginDialogRequest, () => void>();
const viewLog = createLogger("plugin-views");
function updatePluginDialog(
  get: Getter,
  set: Setter,
  update: PluginDialogRequest | null | ((previous: PluginDialogRequest | null) => PluginDialogRequest | null),
): void {
  const previous = get(pluginDialogStateAtom);
  let next = typeof update === "function" ? update(previous) : update;
  if (next === previous) return;
  if (next) {
    const request = next;
    try {
      dialogOwnerWatches.set(
        request,
        observePluginCallbackOwners([request.owner, request.view], () => {
          if (get(pluginDialogStateAtom)?.requestId === request.requestId) updatePluginDialog(get, set, null);
        }),
      );
    } catch (error) {
      viewLog.warn("Dialog owner is unavailable", error);
      try {
        releasePluginCallbacks(request.view);
      } catch (cleanupError) {
        viewLog.warn("Unavailable dialog cleanup failed", cleanupError);
      }
      next = null;
    }
  }
  set(pluginDialogStateAtom, next);
  if (previous) {
    dialogOwnerWatches.get(previous)?.();
    dialogOwnerWatches.delete(previous);
  }
  if (previous?.view !== next?.view) {
    try {
      releasePluginCallbacks(previous?.view, next?.view);
    } catch (error) {
      viewLog.warn("Retired dialog cleanup failed", error);
    }
  }
}
export const pluginDialogAtom = atom((get) => get(pluginDialogStateAtom), updatePluginDialog);

export function openPluginDialog(request: Omit<PluginDialogRequest, "requestId">): string {
  const requestId = crypto.randomUUID();
  store.set(pluginDialogAtom, { ...request, requestId });
  return requestId;
}

/** Fill a pending Dialog only if it still belongs to this request. */
export function resolvePluginDialog(requestId: string, view: PluginView): boolean {
  const current = store.get(pluginDialogAtom);
  if (current?.requestId !== requestId) {
    releasePluginCallbacks(view);
    return false;
  }
  store.set(pluginDialogAtom, { ...current, view, failure: undefined });
  return true;
}

/** Mark a pending Dialog failed (in-place error state) if it's still this request's. */
export function failPluginDialog(requestId: string, failure: { code?: string; retry?: () => void }): boolean {
  const current = store.get(pluginDialogAtom);
  if (current?.requestId !== requestId) return false;
  store.set(pluginDialogAtom, { ...current, view: null, failure });
  return true;
}

/** Close a pending Dialog without disturbing a newer request. */
export function closePluginDialog(requestId: string): boolean {
  if (store.get(pluginDialogAtom)?.requestId !== requestId) return false;
  store.set(pluginDialogAtom, null);
  return true;
}
