import { expect, test } from "bun:test";
import type { PluginDetailView, PluginInferenceInput, PluginView, PluginViewContent } from "@read-aware/plugin-types";
import { passageView } from "../src/passage-view";
import type { DictionaryContext } from "../src/types";
import { createLiveView } from "../../../apps/web/src/features/plugins/runtime/plugin-live-view";

type Request = PluginInferenceInput & { onText?: (delta: string) => void };
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const book = { id: "book-1", title: "Probe" };
const passage = { text: "He had gone away. Night fell.", context: "Before. He had gone away. Night fell.", book };
const ENTRY = "GIST: dark hours\nHEADWORD: night\nSENSE: noun | the dark part of a day\n";

function fixture() {
  const collections = new Map<string, Map<string, unknown>>();
  const preferences = new Map<string, unknown>();
  const requests: Request[] = [];
  const published: PluginViewContent[] = [];
  const toasts: unknown[] = [];
  const answers: { resolve(text: string): void; reject(error: unknown): void }[] = [];
  const ctx = {
    locale: "en",
    services: {
      ui: {
        publishView: async (_: unknown, update: { view: PluginViewContent }) => {
          published.push(update.view);
          return { status: "applied" };
        },
        showToast: (toast: unknown) => toasts.push(toast),
      },
      storage: {
        get: (key: string) => preferences.get(key),
        set: async (key: string, value: unknown) => void preferences.set(key, value),
        collection: (name: string) => {
          const rows = collections.get(name) ?? new Map<string, unknown>();
          collections.set(name, rows);
          return {
            get: async (id: string) => (rows.has(id) ? { id, data: rows.get(id) } : undefined),
            put: async (id: string, value: unknown) => void rows.set(id, value),
          };
        },
      },
      llm: {
        askDetailed: (request: Request) => {
          requests.push(request);
          return new Promise((resolve, reject) => {
            answers.push({
              resolve: (text) => {
                request.onText?.(text);
                resolve({ value: text, attempts: [{ stopReason: "stop" }] });
              },
              reject,
            });
          });
        },
      },
    },
  } as unknown as DictionaryContext;
  ctx.services.ui.liveView = createLiveView(() => ctx.services.ui.publishView);
  return { ctx, collections, preferences, requests, published, toasts, answers };
}
const detail = (view: PluginViewContent | undefined) => view as PluginDetailView;
const textOf = (view: PluginViewContent | undefined) => {
  const block = detail(view).content[0]!;
  if (block.kind !== "parallelText") throw new Error(`expected the text, got ${block.kind}`);
  return block;
};
const last = <T>(items: readonly T[]): T | undefined => items[items.length - 1];
const opened = (result: unknown) => (result as { view: PluginView }).view;

test("the original is there at once, its translation arrives in the open view", async () => {
  const f = fixture();
  const { view } = await passageView(f.ctx, passage);
  expect(view.size).toBe("wide");
  expect(textOf(view)).toMatchObject({
    parts: [
      { source: "He had gone away.", target: undefined },
      { source: "Night fell.", target: undefined },
    ],
    targetLanguage: "en",
    pending: true,
  });
  await view.live!.subscribe({ id: "frame" });
  f.answers[0]!.resolve("[1] He left.\n[2] It got dark.");
  await tick();
  await tick();
  expect(textOf(last(f.published))).toMatchObject({
    parts: [{ target: "He left." }, { target: "It got dark." }],
    pending: false,
  });
  // A passage is read, not collected: only looked-up words are saved.
  expect(f.collections.get("words")).toBeUndefined();
});

test("a word taken from the original is explained in its sentence and saved; the next passage needs no hint", async () => {
  const f = fixture();
  const { view } = await passageView(f.ctx, passage);
  expect(last(detail(view).content)).toMatchObject({ kind: "text", variant: "caption" });
  const looking = textOf(view).pick!.onPick({ text: "Night", context: "Night fell.", extent: "phrase" });
  await tick();
  expect(f.requests[1]!.readingContext).toMatchObject({ selection: "Night", surrounding: "Night fell." });
  f.answers[1]!.resolve(ENTRY);
  const card = detail(opened(await looking));
  expect(card.content[0]).toMatchObject({ kind: "dictionary", entry: { gist: "dark hours" } });
  await tick();
  expect([...f.collections.get("words")!.values()]).toMatchObject([
    { term: "Night", context: "Night fell.", bookTitle: "Probe" },
  ]);
  // The line stays while this view is open, so nothing moves.
  await view.live!.subscribe({ id: "frame" });
  await tick();
  expect(detail(last(f.published)).content.map((block) => block.kind)).toEqual(["parallelText", "text"]);
  const next = await passageView(f.ctx, passage);
  expect(detail(next.view).content.map((block) => block.kind)).toEqual(["parallelText"]);
});

test("a whole sentence taken from the original is translated, not defined", async () => {
  const f = fixture();
  const { view } = await passageView(f.ctx, passage);
  const text = "He had gone away.";
  const card = opened(await textOf(view).pick!.onPick({ text, context: text, extent: "passage" }));
  expect(textOf(card).parts).toHaveLength(1);
});

test("closing the view stops the translation, and nothing is reported", async () => {
  const f = fixture();
  const { view } = await passageView(f.ctx, passage);
  await view.live!.subscribe({ id: "frame" });
  await tick();
  const count = f.published.length;
  void view.onClose!({ reason: "closed" });
  expect(f.requests[0]!.signal!.aborted).toBe(true);
  f.answers[0]!.reject(new Error("cancelled"));
  await tick();
  expect(f.published).toHaveLength(count);
});

test("a failure at the start is the dialog's own; later it stands under what was translated, and goes on from there", async () => {
  const f = fixture();
  const opening = passageView(f.ctx, passage);
  await tick();
  const failure = Object.assign(new Error("not set up"), { code: "ai/not-configured" });
  f.answers[0]!.reject(failure);
  await expect(opening).rejects.toBe(failure);

  const { view } = await passageView(f.ctx, passage);
  await view.live!.subscribe({ id: "frame" });
  f.requests[1]!.onText!("[1] He left.");
  f.answers[1]!.reject(Object.assign(new Error("offline"), { code: "ai/network" }));
  await tick();
  await tick();
  const failed = detail(last(f.published));
  expect(failed.content.map((block) => block.kind)).toEqual(["parallelText", "error", "actions"]);
  const actions = failed.content[2]!;
  if (actions.kind !== "actions") throw new Error("expected the retry");
  const again = actions.actions[0]!.run();
  await tick();
  expect(f.requests[2]!.readingContext!.selection).toBe("[1] Night fell.");
  f.answers[2]!.resolve("[1] It got dark.");
  expect(await again).toMatchObject({ navigation: "replace" });
});

test("another language is remembered and translated into", async () => {
  const f = fixture();
  const { view } = await passageView(f.ctx, { ...passage, text: "He had gone away." });
  expect(view.size).toBe("standard");
  const next = await detail(view).controls![0]!.onChange("tr");
  expect(f.preferences.get("language")).toBe("tr");
  expect(textOf(opened(next)).targetLanguage).toBe("tr");
  expect(f.requests[1]!.system).toContain("Turkish");
});
