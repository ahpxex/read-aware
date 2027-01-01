/** The reader's say before a plugin deletes what is theirs (docs/plugins/plugin-system.md, "What A Plugin May Replace"). */
import { atom, getDefaultStore } from "jotai";
import { AppError, ERR_PLUGIN_DECLINED } from "@read-aware/core";

const store = getDefaultStore();

/** What would be deleted, told by what the reader knows it by: a book by its title, a mark by its words. */
export type PluginDeletion = { kind: "books" | "marks"; count: number; names: readonly string[] };

export type PluginDeletionRequest = PluginDeletion & {
  plugin: { id: string; name: string };
  answer: (approved: boolean) => void;
};

const requestsAtom = atom<readonly PluginDeletionRequest[]>([]);

/** The question to put to the reader now; the others wait for its answer. */
export const pluginDeletionAtom = atom((get) => get(requestsAtom)[0] ?? null);

/**
 * Resolves once the reader agreed and rejects with `plugin/declined` when they
 * did not. Declining one question declines what else the same plugin has asked
 * by then: a plugin that deletes one by one is answered once.
 */
export function askToDelete(
  plugin: PluginDeletionRequest["plugin"],
  deletion: PluginDeletion,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const settle = (finish: () => void) => {
      signal.removeEventListener("abort", stop);
      store.set(requestsAtom, (waiting) => waiting.filter((other) => other !== request));
      finish();
    };
    const request: PluginDeletionRequest = {
      ...deletion,
      plugin,
      answer: (approved) => {
        settle(approved ? resolve : () => reject(new AppError(ERR_PLUGIN_DECLINED, "The reader kept it")));
        if (approved) return;
        store
          .get(requestsAtom)
          .find((other) => other.plugin.id === plugin.id)
          ?.answer(false);
      },
    };
    // The plugin stopped: nobody is waiting for the answer any more.
    const stop = () => settle(() => reject(signal.reason));
    signal.addEventListener("abort", stop, { once: true });
    store.set(requestsAtom, (waiting) => [...waiting, request]);
  });
}
