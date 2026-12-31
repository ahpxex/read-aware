import { expect, test } from "bun:test";
import type {
  PluginDetailView,
  PluginDictionaryEntry,
  PluginDocument,
  PluginViewContent,
  PluginViewUpdateReceipt,
} from "@read-aware/plugin-types";
import { liveEntryView } from "../src/live-entry";
import type { EntryProgress } from "../src/lookup";
import type { DictionaryContext, SavedWord } from "../src/types";
import { createLiveView } from "../../../apps/web/src/features/plugins/runtime/plugin-live-view";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const gist: PluginDictionaryEntry = { headword: "ineffable", gist: "unspeakable", senses: [] };
const full: PluginDictionaryEntry = {
  headword: "ineffable",
  gist: "unspeakable",
  senses: [{ partOfSpeech: "adjective", definition: "too great for words", examples: [] }],
};
const doc = {
  id: "English ineffable",
  data: { term: "ineffable", language: "English", entry: full, addedAt: "2026-12-08T00:00:00.000Z" },
} as PluginDocument<SavedWord>;
const finalView: PluginDetailView = {
  kind: "detail",
  content: [{ kind: "dictionary", entry: doc.data.entry }],
  actions: [{ id: "remove", label: "Delete", run: () => undefined }],
};
const savedView = (saved: PluginDocument<SavedWord>): PluginDetailView => {
  expect(saved).toBe(doc);
  return finalView;
};
const last = <T>(items: T[]): T | undefined => items[items.length - 1];

function fixture() {
  const published: PluginViewContent[] = [];
  const toasts: unknown[] = [];
  let receipt: PluginViewUpdateReceipt["status"] = "applied";
  let gate: Promise<void> | null = null;
  const ctx = {
    locale: "en",
    services: {
      ui: {
        publishView: async (_channel: unknown, update: { revision: number; view: PluginViewContent }) => {
          published.push(update.view);
          if (gate) await gate;
          return { status: receipt };
        },
        showToast: (toast: unknown) => toasts.push(toast),
      },
    },
  } as unknown as DictionaryContext;
  ctx.services.ui.liveView = createLiveView(() => ctx.services.ui.publishView);
  let progress!: EntryProgress;
  let finish!: (saved: PluginDocument<SavedWord>) => void;
  let fail!: (error: unknown) => void;
  const job = (onProgress: EntryProgress) => {
    progress = onProgress;
    return new Promise<PluginDocument<SavedWord>>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
  };
  return {
    ctx,
    job,
    published,
    toasts,
    progress: (entry: PluginDictionaryEntry) => progress(entry),
    finish: (saved = doc) => finish(saved),
    fail: (error: unknown) => fail(error),
    inactive() {
      receipt = "inactive";
    },
    hold() {
      let open!: () => void;
      gate = new Promise((resolve) => {
        open = resolve;
      });
      return () => {
        gate = null;
        open();
      };
    },
  };
}

const options = (f: ReturnType<typeof fixture>) => ({
  job: f.job,
  term: "ineffable",
  passage: "an ineffable joy",
  bookTitle: "Probe",
  savedView,
  savedToast: "Saved “ineffable”",
});

test("the dialog opens on the gist, follows the entry live, and ends on the saved word", async () => {
  const f = fixture();
  const opening = liveEntryView(f.ctx, options(f));
  f.progress(gist);
  const { view, toast } = await opening;
  expect(toast).toBeUndefined();
  expect(view).toMatchObject({
    kind: "detail",
    content: [
      { kind: "dictionary", entry: gist },
      { kind: "quote", text: "an ineffable joy", caption: "Probe" },
      { kind: "text", text: "Writing the full entry…" },
    ],
  });
  const subscription = await view.live!.subscribe({ id: "frame" });
  await tick();
  // Each subscription starts with the current snapshot.
  expect(f.published).toHaveLength(1);
  f.progress(full);
  f.finish();
  await tick();
  await tick();
  expect(last(f.published)).toBe(finalView);
  expect(f.toasts).toEqual(["Saved “ineffable”"]);
  subscription.dispose();
});

test("a slow lookup opens on its word, and shows there what went wrong", async () => {
  const f = fixture();
  const { view } = await liveEntryView(f.ctx, options(f));
  const word = { kind: "dictionary", entry: { headword: "ineffable", senses: [] } };
  expect((view as PluginDetailView).content[0]).toEqual(word as never);
  const subscription = await view.live!.subscribe({ id: "frame" });
  f.fail(Object.assign(new Error("offline"), { code: "ai/network" }));
  await tick();
  await tick();
  const failed = last(f.published) as PluginDetailView;
  expect(failed.content[0]).toEqual(word as never);
  expect(failed.content).toContainEqual({ kind: "error", code: "ai/network" });
  subscription.dispose();
});

test("updates are coalesced while one is in flight and stop once the frame is gone", async () => {
  const f = fixture();
  const opening = liveEntryView(f.ctx, options(f));
  f.progress(gist);
  const { view } = await opening;
  const release = f.hold();
  const subscription = await view.live!.subscribe({ id: "frame" });
  for (let index = 0; index < 5; index++)
    f.progress({ ...full, gist: `${gist.gist} ${index}` } as PluginDictionaryEntry);
  expect(f.published).toHaveLength(1);
  release();
  await tick();
  // Only the latest state follows the update that was in flight.
  expect(f.published).toHaveLength(2);
  expect((f.published[1] as PluginDetailView).content[0]).toMatchObject({ entry: { gist: "unspeakable 4" } });
  f.inactive();
  f.progress(full);
  await tick();
  const count = f.published.length;
  f.progress({ ...full, gist: "later" });
  f.finish();
  await tick();
  expect(f.published).toHaveLength(count);
  expect(f.toasts).toEqual(["Saved “ineffable”"]);
  subscription.dispose();
});

test("closing the dialog leaves the lookup running but shows no toast", async () => {
  const f = fixture();
  const opening = liveEntryView(f.ctx, options(f));
  f.progress(gist);
  const { view } = await opening;
  const subscription = await view.live!.subscribe({ id: "frame" });
  subscription.dispose();
  f.finish();
  await tick();
  expect(f.toasts).toEqual([]);
});

test("a cached entry opens as the saved word with its toast", async () => {
  const f = fixture();
  const opening = liveEntryView(f.ctx, options(f));
  f.finish();
  expect(await opening).toEqual({ view: finalView, toast: "Saved “ineffable”" });
});

test("a failure before anything was written rejects for the host's own error and retry", async () => {
  const f = fixture();
  const opening = liveEntryView(f.ctx, options(f));
  const failure = Object.assign(new Error("offline"), { code: "ai/network" });
  f.fail(failure);
  await expect(opening).rejects.toBe(failure);
});

test("a failure midway keeps what was written, shows the error and offers a fresh attempt", async () => {
  const f = fixture();
  const opening = liveEntryView(f.ctx, options(f));
  f.progress(gist);
  const { view } = await opening;
  await view.live!.subscribe({ id: "frame" });
  f.fail(Object.assign(new Error("offline"), { code: "ai/network" }));
  await tick();
  await tick();
  const failed = last(f.published) as PluginDetailView;
  expect(failed.content.slice(0, 3)).toEqual([
    { kind: "dictionary", entry: gist },
    { kind: "quote", text: "an ineffable joy", caption: "Probe" },
    { kind: "error", code: "ai/network" },
  ]);
  const retry = failed.content[3];
  if (retry?.kind !== "actions") throw new Error("expected the retry action");
  const again = retry.actions[0]!.run();
  f.progress(gist);
  expect(await again).toMatchObject({ navigation: "replace", view: { kind: "detail" } });
});
