import { userDomain } from "@/domain";
import { runPluginContribution } from "@/features/plugins";
import type { RegisteredComposerAction } from "@/features/plugins/runtime";
import type { ComposerDraft, ComposerTarget } from "../lib/composer-draft";

/**
 * Runs what a plugin offers at a message field: it is told what the message
 * holds so far, and the words it answers with, or that the reader chooses in
 * what it opens, go into the draft it was chosen at.
 */
export function useComposerAction(
  target: ComposerTarget,
  draft: ComposerDraft,
  add: (words: string) => void,
): (action: RegisteredComposerAction) => void {
  const { kind, id } = target;
  const passage = draft.passage?.text ?? null;
  const { text } = draft;
  return (action) =>
    void runPluginContribution(
      action.pluginId,
      action.pluginName,
      async () => {
        const book = kind === "book" ? await userDomain.library.queries.books.get(id) : null;
        return action.run({
          book: book && { id: book.id, title: book.title, author: book.author },
          text,
          passage,
        });
      },
      { presentation: action.presentation, owner: action.run, title: action.title, draft: add },
    );
}
