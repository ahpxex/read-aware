import { getDefaultStore } from "jotai";
import { answerDeletion, pluginDeletionAtom } from "@/features/plugins/state/deletion-consent";

/**
 * A reader who agrees to everything a plugin asks to delete, for tests of what
 * comes after; the question itself is PluginDeletionDialog's test. Returns the
 * way to stop.
 */
export function agreeToDeletions(): () => void {
  const store = getDefaultStore();
  return store.sub(pluginDeletionAtom, () => {
    const question = store.get(pluginDeletionAtom);
    if (question) answerDeletion(question.id, true);
  });
}
