/** The reader's say before a plugin deletes what is theirs (docs/plugins/plugin-system.md, "What A Plugin May Replace"). */
import { atom, getDefaultStore } from "jotai";
import { AppError, ERR_PLUGIN_DECLINED } from "@read-aware/core";

const store = getDefaultStore();

/** What would be deleted, told by what the reader knows it by: a book by its title, a mark by its words. */
export type PluginDeletion = { kind: "books" | "marks"; names: readonly string[] };

type Ask = { names: readonly string[]; settle: (approved: boolean) => void };

/** One question to the reader. What it covers never changes once it is the one they see. */
export type PluginDeletionQuestion = {
  id: number;
  kind: PluginDeletion["kind"];
  plugin: { id: string; name: string };
  asks: readonly Ask[];
};

let asked = 0;
const questionsAtom = atom<readonly PluginDeletionQuestion[]>([]);

/** The question to put to the reader now; the others wait for its answer. */
export const pluginDeletionAtom = atom((get) => get(questionsAtom)[0] ?? null);

/**
 * Answers the question with this id, and no other: an answer that comes late
 * never falls to the question after it. Declining also declines what else the
 * same plugin has asked by then.
 */
export function answerDeletion(id: number, approved: boolean): void {
  const question = store.get(questionsAtom).find((other) => other.id === id);
  if (!question) return;
  const over = (other: PluginDeletionQuestion) =>
    other === question || (!approved && other.plugin.id === question.plugin.id);
  const answered = store.get(questionsAtom).filter(over);
  store.set(questionsAtom, (questions) => questions.filter((other) => !over(other)));
  for (const { asks } of answered) for (const ask of asks) ask.settle(approved);
}

/**
 * Resolves once the reader agreed and rejects with `plugin/declined` when they
 * did not. What a plugin asks while the reader is still at a question of its
 * is put together into the next: one that deletes one by one is not a row of
 * dialogs to press away.
 */
export function askToDelete(
  plugin: PluginDeletionQuestion["plugin"],
  { kind, names }: PluginDeletion,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const ask: Ask = {
      names,
      settle: (approved) => {
        signal.removeEventListener("abort", stop);
        if (approved) resolve();
        else reject(new AppError(ERR_PLUGIN_DECLINED, "The reader kept it"));
      },
    };
    // The plugin stopped: nobody is waiting for the answer any more.
    const stop = () => {
      store.set(questionsAtom, (questions) =>
        questions.flatMap((question) => {
          const asks = question.asks.filter((other) => other !== ask);
          if (asks.length === question.asks.length) return [question];
          return asks.length ? [{ ...question, asks }] : [];
        }),
      );
      reject(signal.reason);
    };
    signal.addEventListener("abort", stop, { once: true });
    store.set(questionsAtom, (questions) => {
      const waiting = questions.findIndex((other, n) => n > 0 && other.plugin.id === plugin.id && other.kind === kind);
      if (waiting < 0) return [...questions, { id: ++asked, kind, plugin, asks: [ask] }];
      return questions.map((other, n) => (n === waiting ? { ...other, asks: [...other.asks, ask] } : other));
    });
  });
}
