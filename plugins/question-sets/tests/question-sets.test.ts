import { expect, test } from "bun:test";
import type {
  ComposerActionInput,
  PluginComposerAction,
  PluginContext,
  PluginListView,
} from "@read-aware/plugin-types";
import manifest from "../manifest.json";
import plugin from "../src/index";
import { ACROSS_BOOKS, BOOK_SETS } from "../src/sets";
import { STRINGS } from "../src/strings";

const LANGUAGES = ["zh-Hans", "zh-Hant", "ja", "ko", "de", "fr", "es", "it", "pt-BR", "ru", "tr"].sort();
const translated = (bundle: object) =>
  Object.keys(bundle)
    .filter((tag) => tag !== "default")
    .sort();

function start(locale = "en") {
  const stored = new Map<string, unknown>();
  let action!: PluginComposerAction;
  const ctx = {
    locale,
    contributions: {
      composerActions: {
        register(registered: PluginComposerAction) {
          action = registered;
          return { dispose() {}, updateState: async () => ({ status: "applied" }) };
        },
      },
    },
    services: {
      storage: {
        get: (key: string) => stored.get(key) ?? null,
        set: async (key: string, value: unknown) => void stored.set(key, value),
      },
    },
  } as unknown as PluginContext;
  void plugin.activate(ctx);
  const open = async (book: ComposerActionInput["book"]) => {
    const result = await action.run({ book, text: "", passage: null });
    return (result as { view: PluginListView }).view;
  };
  return { open, stored };
}
const BOOK = { id: "b1", title: "Walden" };
const choose = async (view: PluginListView, title: string) =>
  await view.items.find((item) => item.title === title)!.onSelect!();

test("every set asks as many questions in each of the app's languages, no two alike", () => {
  expect(Object.keys(manifest.translations).sort()).toEqual(LANGUAGES);
  for (const bundle of Object.values(STRINGS)) expect(translated(bundle)).toEqual(LANGUAGES);
  for (const set of [ACROSS_BOOKS, ...BOOK_SETS]) {
    expect(translated(set.title), set.id).toEqual(LANGUAGES);
    expect(translated(set.questions), set.id).toEqual(LANGUAGES);
    for (const [locale, questions] of Object.entries(set.questions)) {
      expect(questions, `${set.id} ${locale}`).toHaveLength(5);
      expect(new Set(questions).size, `${set.id} ${locale}`).toBe(5);
      for (const question of questions) expect(question, `${set.id} ${locale}`).toMatch(/[.?。？]$/);
    }
  }
});

test("a book is asked about by its kind, and is that kind from its first question on", async () => {
  const { open, stored } = start();
  const kinds = await open(BOOK);
  expect(kinds.title).toBe("What kind of book is this?");
  const fiction = ((await choose(kinds, "Fiction")) as { view: PluginListView }).view;
  expect(stored.size).toBe(0);
  const question = "Who is telling this story, and how far can I trust them?";
  expect(await choose(fiction, question)).toEqual({ draft: question });

  const again = await open(BOOK);
  expect(again.title).toBe("Fiction");
  const other = (await again.actions![0]!.run()) as { view: PluginListView };
  expect(other.view.items).toHaveLength(BOOK_SETS.length);
  // Another book is asked about anew.
  expect((await open({ id: "b2", title: "Emma" })).title).toBe("What kind of book is this?");
});

test("on the Agent page the questions are about all of the books, in the app's language", async () => {
  const { open, stored } = start("zh-Hans");
  const view = await open(null);
  expect(view.title).toBe("读过的书之间");
  expect(await choose(view, view.items[0]!.title)).toEqual({ draft: "我最近读的都在讲什么？它们之间有什么联系？" });
  expect(stored.size).toBe(0);
});
