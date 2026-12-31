import { expect, spyOn, test } from "bun:test";
import type { PluginBlock, PluginContext, PluginViewContent } from "@read-aware/plugin-types";
import { createLiveView } from "../../../apps/web/src/features/plugins/runtime/plugin-live-view";
import { lookUpBooksView } from "../src/look-up-books";

const books = ["Dune", "Emma", "Walden", "Ulysses", "Middlemarch"].map((title) => ({ id: title, title }));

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

const listed = (blocks: PluginBlock[], title: string) =>
  blocks.flatMap((block) =>
    block.kind === "section" && block.title === title
      ? block.blocks.flatMap((rows) => (rows.kind === "keyValue" ? rows.rows.map((row) => row.label) : []))
      : [],
  );

test("the books are looked up one by one, with the one it is at on view, and then what came of it", async () => {
  const f = fixture();
  const answers: ((found: number) => void)[] = [];
  const view = await lookUpBooksView(f.ctx, books.slice(0, 2), () => new Promise((done) => answers.push(done)));
  expect(view).toMatchObject({ blocks: [{ kind: "progress", value: 0, max: 2, label: "Dune" }] });
  await view.live!.subscribe({ id: "frame" });
  expect(answers).toHaveLength(1);
  answers[0]!(7);
  await Bun.sleep(1);
  expect(f.blocks()).toMatchObject([{ kind: "progress", value: 1, max: 2, label: "Emma" }]);
  answers[1]!(0);
  await Bun.sleep(1);
  expect(f.blocks()[0]).toEqual({ kind: "text", text: "Details found: 1 of 2" });
  expect(listed(f.blocks(), "Not in Open Library")).toEqual(["Emma"]);
  expect(f.blocks().some((block) => block.kind === "actions" || block.kind === "error")).toBe(false);
  expect(f.toasts).toEqual([]);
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
      return 1;
    });
    await view.live!.subscribe({ id: "frame" });
    await Bun.sleep(40);
    expect(asked).toEqual(["Dune", "Emma", "Walden"]);
    expect(f.blocks()).toContainEqual({ kind: "error", code: "plugin/network-failed" });
    expect(listed(f.blocks(), "Not looked up yet")).toEqual(["Emma", "Walden", "Ulysses", "Middlemarch"]);

    offline = false;
    const again = f.blocks().find((block) => block.kind === "actions")!;
    const next = (await again.actions[0]!.run()) as { navigation: string; view: typeof view };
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
  const answers: ((found: number) => void)[] = [];
  const view = await lookUpBooksView(f.ctx, books, () => new Promise((done) => answers.push(done)));
  await view.live!.subscribe({ id: "frame" });
  const [progress] = (view as { blocks: PluginBlock[] }).blocks;
  if (progress?.kind !== "progress") throw new Error("expected the progress");
  await progress.cancel!.run();
  answers[0]!(3);
  await Bun.sleep(1);
  expect(answers).toHaveLength(1);
  expect(listed(f.blocks(), "Not looked up yet")).toEqual(["Emma", "Walden", "Ulysses", "Middlemarch"]);
});
