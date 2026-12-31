/** A figure in a reply: what can be pressed in it, what it is to someone who cannot see it, and what happens when its book is gone. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { FigureSource } from "@read-aware/core";
import { ToastProvider } from "@read-aware/ui";
import { installDom, type TestDom } from "@read-aware/ui/testing";
import { initI18n } from "@/i18n";
import { layoutFigure } from "@/features/ai/lib/figure";
import { measureByRule } from "@/features/ai/lib/figure/measure";
import { FIGURE_SAMPLES } from "./figure-samples";
import { FigureDrawing } from "./FigureDrawing";
import { ReplyFigure } from "./ReplyFigure";

let dom: TestDom;
beforeEach(async () => {
  dom = installDom();
  await initI18n("en");
});
afterEach(() => dom.cleanup());

const drawing = (figure: (typeof FIGURE_SAMPLES)[keyof typeof FIGURE_SAMPLES]) =>
  layoutFigure(figure, { width: 312, size: 13, measure: measureByRule, number: String });

test("what has a place in the book is pressed to go there, by hand or by keyboard; the rest is not a button", async () => {
  const went: FigureSource[] = [];
  const figure = FIGURE_SAMPLES.timeline;
  await dom.render(
    <FigureDrawing drawing={drawing(figure)} title={figure.title} onShow={(source) => went.push(source)} />,
  );
  const shown = dom.within(dom.screen.getByRole("group", { name: figure.title }));
  const meeting = shown.getByRole("button", { name: /^Show in the book: 第一天, 一家人在修道院见面/ });
  expect(shown.getAllByRole("button")).toHaveLength(2);
  await dom.user.click(meeting);
  meeting.focus();
  await dom.user.keyboard("{Enter}");
  expect(went.map((source) => source.chapterIndex)).toEqual([8, 8]);
  // Said all the same, though it leads nowhere.
  expect(shown.getByText("费奥多尔被杀")).toBeTruthy();
});

test("every kind is on the page with its title and can be enlarged and copied", async () => {
  await dom.render(
    <ToastProvider>
      {Object.values(FIGURE_SAMPLES).map((figure) => (
        <ReplyFigure key={figure.title} figure={figure} />
      ))}
    </ToastProvider>,
  );
  const count = Object.keys(FIGURE_SAMPLES).length;
  for (const { title } of Object.values(FIGURE_SAMPLES))
    expect(dom.screen.getByRole("group", { name: title })).toBeTruthy();
  expect(dom.screen.getAllByRole("button", { name: "Enlarge the figure" })).toHaveLength(count);
  expect(dom.screen.getAllByRole("button", { name: "Copy the figure as an image" })).toHaveLength(count);
});

test("a picture that cannot be made is said so, not passed over", async () => {
  await dom.render(
    <ToastProvider>
      <ReplyFigure figure={FIGURE_SAMPLES.bars} />
    </ToastProvider>,
  );
  // This window has no canvas to paint on.
  await dom.user.click(dom.screen.getByRole("button", { name: "Enlarge the figure" }));
  expect(await dom.screen.findByText("Couldn’t enlarge the figure")).toBeTruthy();
});
