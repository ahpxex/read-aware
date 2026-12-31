import { expect, test } from "bun:test";
import type { PluginDocument, PluginDocumentObservation, PluginListView } from "@read-aware/plugin-types";
import type { DictionaryContext, SavedWord } from "../src/types";
import { notebookView } from "../src/views";

const word = (term: string): PluginDocument<SavedWord> => ({
  id: term,
  revision: term,
  updatedAt: "2026-12-31T00:00:00.000Z",
  data: {
    term,
    language: "English",
    entry: { headword: term, senses: [{ partOfSpeech: "", definition: `What ${term} means`, examples: [] }] },
    addedAt: "2026-12-31T00:00:00.000Z",
  },
});

test("an open word list shows the words another device saves", async () => {
  const saved = [word("dilemma")];
  const published: { revision: number; view: PluginListView }[] = [];
  let changed!: (change: PluginDocumentObservation) => Promise<void>;
  let observed: unknown;
  let disposed = false;
  const ctx = {
    locale: "en",
    services: {
      storage: {
        collection: () => ({ list: async () => [...saved] }),
        observeDocuments(query: unknown, handler: typeof changed) {
          observed = query;
          changed = handler;
          return { dispose: () => (disposed = true) };
        },
      },
      ui: {
        publishView: async (_channel: unknown, update: { revision: number; view: PluginListView }) => {
          published.push(update);
          return { status: "applied" };
        },
      },
    },
  } as unknown as DictionaryContext;

  const view = await notebookView(ctx);
  expect(view.items.map((item) => item.title)).toEqual(["dilemma"]);
  const subscription = await view.live!.subscribe({} as never);
  expect(observed).toMatchObject({ collection: "words", kind: "page" });

  saved.unshift(word("stink"));
  const result = { kind: "page" as const, page: { status: "ready" as const, items: [], nextCursor: null } };
  await changed({ sequence: 1, status: "ready", result });
  await changed({ sequence: 2, status: "error", errorCode: "db/locked" });
  expect(published).toHaveLength(1);
  expect(published[0]).toMatchObject({ revision: 1 });
  expect(published[0]!.view.items.map((item) => item.title)).toEqual(["stink", "dilemma"]);

  subscription.dispose();
  expect(disposed).toBe(true);
});
