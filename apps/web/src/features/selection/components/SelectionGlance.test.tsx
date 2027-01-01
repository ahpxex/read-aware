/**
 * The card in which plugins speak of selected words by themselves, once the
 * selection rests; it goes with the words. The plugin side is what a plugin
 * registers.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { AppError } from "@read-aware/core";
import type { PluginView, SelectionActionInput } from "@read-aware/plugin-types";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import type { RegisteredSelectionAction } from "@/features/plugins";
import { registerSelectionActionContribution } from "@/features/plugins/state/contributions";
import { GLANCE_SETTLE_MS } from "./SelectionGlance";
import { SelectionMenu } from "./SelectionMenu";

const says = (text: string): PluginView => ({ kind: "blocks", blocks: [{ kind: "text", text }] });
const rest = () => new Promise((resolve) => setTimeout(resolve, GLANCE_SETTLE_MS + 60));

let app: AppDom;
let registered: { dispose(): void }[];
beforeEach(async () => {
  app = await installAppDom();
  app.native.answer("text_services_list", { lookUp: false, share: false, apps: [] });
  registered = [];
});
afterEach(async () => {
  await act(async () => registered.forEach((registration) => registration.dispose()));
  await app.cleanup();
});

function offer(id: string, glance: RegisteredSelectionAction["glance"]) {
  registered.push(
    registerSelectionActionContribution({
      key: `words:${id}`,
      pluginId: "words",
      pluginName: "Words",
      id,
      title: id,
      run: () => {},
      glance,
    }),
  );
}
const over = (text: string) => (
  <SelectionMenu
    anchorRect={{ left: 100, top: 100, width: 50, height: 20 }}
    passageKey={text}
    onCopy={() => {}}
    pluginInput={{
      text,
      cfiRange: null,
      chapterHref: null,
      book: { id: "emma", title: "Emma" },
      source: "selection",
    }}
  />
);

test("the card stands beside the bar, and goes with its plugin", async () => {
  offer("Explain", () => says("Said"));
  await app.render(over("handsome"));
  expect(await app.screen.findByText("Said")).toBeDefined();
  expect(app.screen.getByRole("region", { name: "Explain" })).toBeDefined();
  // The bar is there as ever.
  expect(app.screen.getByRole("toolbar")).toBeDefined();
  await act(async () => registered.forEach((registration) => registration.dispose()));
  await eventually(() => expect(app.screen.queryByText("Said")).toBeNull());
});

test("a plugin is asked once the selection rests, and told what kind of words it has", async () => {
  const asked: SelectionActionInput[] = [];
  offer("Explain", (input) => (asked.push(input), says(`On ${input.text}`)));
  await app.render(over("hand"));
  await app.render(over("handsome"));
  expect(await app.screen.findByText("On handsome")).toBeDefined();
  expect(asked.map(({ text, extent }) => [text, extent])).toEqual([["handsome", "phrase"]]);
});

test("words it has nothing to say of have no card", async () => {
  let asked = 0;
  offer("Explain", () => ((asked += 1), null));
  await app.render(over("handsome"));
  await eventually(() => expect(asked).toBe(1));
  await act(rest);
  expect(app.screen.queryByRole("region")).toBeNull();
});

test("a view is told when its selection is gone, also one that came too late to be shown", async () => {
  const ended: string[] = [];
  const late = Promise.withResolvers<PluginView>();
  offer("Explain", ({ text }) => {
    const view = { ...says(`On ${text}`), onClose: () => void ended.push(text) };
    return text === "slow" ? late.promise.then(() => view) : view;
  });
  await app.render(over("handsome"));
  await app.screen.findByText("On handsome");
  await app.render(over("slow"));
  await eventually(() => expect(ended).toEqual(["handsome"]));
  await act(rest);
  await app.render(over("clever"));
  await act(async () => late.resolve(says("")));
  await eventually(() => expect(ended).toEqual(["handsome", "slow"]));
  expect(await app.screen.findByText("On clever")).toBeDefined();
  expect(app.screen.queryByText("On slow")).toBeNull();
});

test("a failure is said in the card, and can be tried again where that helps", async () => {
  let works = false;
  offer("Explain", () => {
    if (!works) throw new AppError("ai/network", "offline", { retryable: true });
    return says("Said");
  });
  await app.render(over("handsome"));
  const retry = await app.screen.findByRole("button", { name: "Try again" });
  works = true;
  await app.user.click(retry);
  expect(await app.screen.findByText("Said")).toBeDefined();
});

test("what several plugins say stands in one card, each under its own name", async () => {
  offer("Explain", () => says("It means kind"));
  offer("Quiet", () => null);
  offer("Count", () => says("Seen 3 times"));
  await app.render(over("handsome"));
  expect((await app.screen.findByRole("region", { name: "Explain" })).textContent).toContain("It means kind");
  expect((await app.screen.findByRole("region", { name: "Count" })).textContent).toContain("Seen 3 times");
  expect(app.screen.queryByRole("region", { name: "Quiet" })).toBeNull();
});
