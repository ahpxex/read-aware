import { expect, spyOn, test } from "bun:test";
import type { PluginBlock, PluginContext, PluginViewContent } from "@read-aware/plugin-types";
import { createLiveView } from "../../../apps/web/src/features/plugins/runtime/plugin-live-view";
import { describeFinds, type Finds } from "../src/finds";
import { lookUpBooksView } from "../src/look-up-books";

const books = ["Dune", "Emma", "Walden", "Ulysses", "Middlemarch"].map((title) => ({ id: title, title }));
const PAGES: Finds = { fields: { "open-library.pages": 412 }, cover: false };

function fixture() {
  const shown: PluginViewContent[] = [];
  const toasts: unknown[] = [];
  const ui = {
    publishView: async (_channel: unknown, update: { view: PluginViewContent }) => {
      shown.push(update.view);
      return { status: "applied" as const };
    },
    showToast: (toast: unknown) => toasts.push(toast),
  } as unknown as PluginContext["services"]["ui"];
  ui.liveView = createLiveView(() => ui.publishView);
  const blocks = () => (shown[shown.length - 1] as { blocks: PluginBlock[] }).blocks;
  return { ctx: { locale: "en", services: { ui } } as unknown as PluginContext, toasts, blocks };
}

const section = (blocks: PluginBlock[], title: string) =>
  blocks.find((block) => block.kind === "section" && block.title === title) as
    | Extract<PluginBlock, { kind: "section" }>
    | undefined;
const rows = (blocks: PluginBlock[]) =>
  blocks.flatMap((block) => (block.kind === "list" ? block.items.map((item) => [item.title, item.subtitle]) : []));
const titles = (blocks: PluginBlock[] | undefined) => rows(blocks ?? []).map(([title]) => title);

test("each book shows what was found for it as it comes in, and then those the catalogue does not have", async () => {
  const f = fixture();
  const answers: ((finds: Finds | null) => void)[] = [];
  const view = await lookUpBooksView(f.ctx, books.slice(0, 2), () => new Promise((done) => answers.push(done)));
  expect(view).toMatchObject({ blocks: [{ kind: "progress", value: 0, max: 2, label: "Dune" }] });
  await view.live!.subscribe({ id: "frame" });
  expect(answers).toHaveLength(1);
  answers[0]!(PAGES);
  await Bun.sleep(1);
  expect(f.blocks()[0]).toMatchObject({ kind: "progress", value: 1, max: 2, label: "Emma" });
  expect(rows(f.blocks())).toEqual([["Dune", "Pages 412"]]);
  answers[1]!(null);
  await Bun.sleep(1);
  expect(f.blocks()[0]).toEqual({ kind: "text", text: "Details found: 1 of 2" });
  expect(rows(f.blocks())).toEqual([["Dune", "Pages 412"]]);
  expect(titles(section(f.blocks(), "Not in Open Library")?.blocks)).toEqual(["Emma"]);
  expect(section(f.blocks(), "Not looked up yet")).toBeUndefined();
  expect(f.blocks().some((block) => block.kind === "error")).toBe(false);
  expect(f.toasts).toEqual([]);
});

test("the books it does not have can be handed to the Agent, by title and author", async () => {
  const f = fixture();
  const view = await lookUpBooksView(
    f.ctx,
    [
      { id: "1", title: "Emma", author: "Jane Austen" },
      { id: "2", title: "My Notes" },
    ],
    async () => null,
  );
  await view.live!.subscribe({ id: "frame" });
  await Bun.sleep(5);
  const answer = (await section(f.blocks(), "Not in Open Library")!.actions![0]!.run()) as { draft: string };
  expect(answer.draft).toMatch(/^Open Library doesn’t have these books\. .+\n- Emma — Jane Austen\n- My Notes$/);
});

test("without an answer twice in a row the rest is left, and can be looked up later", async () => {
  const warned = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const f = fixture();
    const asked: string[] = [];
    let offline = true;
    const view = await lookUpBooksView(f.ctx, books, async (id) => {
      asked.push(id);
      await Bun.sleep(1);
      if (offline && id !== "Dune") throw Object.assign(new Error("offline"), { code: "plugin/network-failed" });
      return PAGES;
    });
    await view.live!.subscribe({ id: "frame" });
    await Bun.sleep(40);
    expect(asked).toEqual(["Dune", "Emma", "Walden"]);
    expect(f.blocks()).toContainEqual({ kind: "error", code: "plugin/network-failed" });
    const rest = section(f.blocks(), "Not looked up yet")!;
    expect(titles(rest.blocks)).toEqual(["Emma", "Walden", "Ulysses", "Middlemarch"]);

    offline = false;
    const next = (await rest.actions![0]!.run()) as { navigation: string; view: typeof view };
    expect(next.navigation).toBe("replace");
    // Closed before it was through: it says so where the reader is.
    const subscription = await next.view.live!.subscribe({ id: "next" });
    subscription.dispose();
    await Bun.sleep(40);
    expect(asked.slice(3)).toEqual(["Emma", "Walden", "Ulysses", "Middlemarch"]);
    expect(f.toasts).toEqual(["Details found: 4 of 4"]);
  } finally {
    warned.mockRestore();
  }
});

test("stopping ends it after the book it is at", async () => {
  const f = fixture();
  const answers: ((finds: Finds | null) => void)[] = [];
  const view = await lookUpBooksView(f.ctx, books, () => new Promise((done) => answers.push(done)));
  await view.live!.subscribe({ id: "frame" });
  const [progress] = (view as { blocks: PluginBlock[] }).blocks;
  if (progress?.kind !== "progress") throw new Error("expected the progress");
  await progress.cancel!.run();
  answers[0]!(PAGES);
  await Bun.sleep(1);
  expect(answers).toHaveLength(1);
  expect(titles(section(f.blocks(), "Not looked up yet")?.blocks)).toEqual([
    "Emma",
    "Walden",
    "Ulysses",
    "Middlemarch",
  ]);
});

test("a find is its short values and the names of the long ones", () => {
  const fields = {
    "open-library.rating": 4.25,
    "open-library.pages": 448,
    "open-library.url": "https://openlibrary.org/works/OL1W",
    description: "How to improve code.",
    subjects: ["Refactoring"],
  };
  expect(describeFinds("en", { fields, cover: true })).toBe("Rating 4.25 · Pages 448 · Description · Subjects · Cover");
  expect(describeFinds("zh-Hans", { fields, cover: false })).toBe("评分 4.25 · 页数 448 · 简介 · 主题");
  expect(describeFinds("en", { fields: { "open-library.url": "https://x" }, cover: false })).toBe("Web page");
});
