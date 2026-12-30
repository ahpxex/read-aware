/** A text beside its counterpart, drawn by the host and driven as a reader does. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import type { PluginPickedWords, PluginView } from "../lib/plugin-types";
import { PluginViewRenderer } from "./PluginViewRenderer";

let dom: AppDom;
let picked: PluginPickedWords[];
beforeEach(async () => {
  picked = [];
  dom = await installAppDom();
  Object.defineProperty(dom.window.Element.prototype, "getClientRects", {
    configurable: true,
    value: () => [{ left: 100, top: 100, right: 140, bottom: 120, width: 40, height: 20 }],
  });
  Object.defineProperty(dom.window.Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ left: 100, top: 100, right: 140, bottom: 120, width: 40, height: 20 }),
  });
});
afterEach(() => dom.cleanup());

const view = (parts: { source: string; target?: string }[], pending = false): PluginView => ({
  kind: "detail",
  content: [
    {
      kind: "parallelText",
      parts,
      pending,
      targetLanguage: "zh-Hans",
      pick: {
        label: "Look up",
        onPick: (words) => {
          picked.push(words);
          return { view: { kind: "markdown", markdown: `About ${words.text}` } };
        },
      },
    },
  ],
});
const PARTS = [{ source: "Now comes the dilemma.", target: "难题来了。" }, { source: "It is easy." }];
const show = (shown: PluginView) => dom.render(<PluginViewRenderer view={shown} />);

test("shows the pairs, and that the next one is on its way", async () => {
  await show(view(PARTS, true));
  expect(dom.screen.getByText("难题来了。").getAttribute("lang")).toBe("zh-Hans");
  expect(dom.screen.getAllByRole("status")).toHaveLength(1);
  await show(view(PARTS));
  expect(dom.screen.queryByRole("status")).toBeNull();
});

test("a pressed word opens in a card beside it, which Escape and a press elsewhere put away", async () => {
  await show(view(PARTS));
  const word = dom.screen.getByRole("button", { name: "dilemma" });
  await dom.user.click(word);
  expect(picked).toEqual([{ text: "dilemma", context: "Now comes the dilemma.", extent: "phrase" }]);
  await dom.within(await dom.screen.findByRole("dialog", { name: "dilemma" })).findByText("About dilemma");
  await dom.user.keyboard("{Escape}");
  expect(dom.screen.queryByRole("dialog", { name: "dilemma" })).toBeNull();
  expect(dom.document.activeElement).toBe(word);

  await dom.user.click(word);
  await dom.screen.findByRole("dialog", { name: "dilemma" });
  await dom.user.click(dom.screen.getByRole("button", { name: "easy" }));
  expect(dom.screen.queryByRole("dialog", { name: "dilemma" })).toBeNull();
  await dom.screen.findByRole("dialog", { name: "easy" });
  await dom.user.click(dom.screen.getByText("难题来了。"));
  expect(dom.screen.queryByRole("dialog", { name: "easy" })).toBeNull();
});

test("the keyboard goes from word to word through one tab stop", async () => {
  await show(view(PARTS));
  await dom.user.tab();
  expect(dom.document.activeElement?.textContent).toBe("Now");
  await dom.user.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}");
  expect(dom.document.activeElement?.textContent).toBe("It");
  await dom.user.keyboard("{Enter}");
  await dom.screen.findByRole("dialog", { name: "It" });
});

test("a selection offers its whole words together, across the pairs too", async () => {
  await show(view(PARTS));
  const at = (name: string) => dom.screen.getByRole("button", { name }).firstChild!;
  dom.document.getSelection()!.setBaseAndExtent(at("comes"), 2, at("It"), 1);
  await dom.user.click(await dom.screen.findByRole("button", { name: "Look up" }));
  expect(picked).toEqual([
    { text: "comes the dilemma. It", context: "Now comes the dilemma. It is easy.", extent: "phrase" },
  ]);
});

test("a hyphenated word is taken whole", async () => {
  await show(view([{ source: "It is not so cut-and-dried." }]));
  await dom.user.click(dom.screen.getByRole("button", { name: "cut-and-dried" }));
  expect(picked.map((words) => words.text)).toEqual(["cut-and-dried"]);
});

test("a selection in the counterpart is for copying: nothing is offered", async () => {
  await show(view(PARTS));
  const text = dom.screen.getByText("难题来了。").firstChild!;
  dom.document.getSelection()!.setBaseAndExtent(text, 0, text, 3);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(dom.screen.queryByRole("button", { name: "Look up" })).toBeNull();
});
