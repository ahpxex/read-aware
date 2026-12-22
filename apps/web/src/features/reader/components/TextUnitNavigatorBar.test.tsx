/**
 * Reading by sentence, worked from the bar: what each layout offers, and what
 * every control asks for. A wide window spreads the actions out; a phone's
 * width puts the marks first and the rest in More.
 */
import { afterEach, expect, test } from "bun:test";
import { createRef } from "react";
import { sentenceMode } from "@tests/fixtures/sentence-mode";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { TextUnitNavigatorBar } from "./TextUnitNavigatorBar";

let app: AppDom;
afterEach(() => app.cleanup());

async function show(props: Partial<Parameters<typeof TextUnitNavigatorBar>[0]> = {}) {
  const asked: unknown[] = [];
  const says = (what: string) => () => asked.push(what);
  await app.render(
    <TextUnitNavigatorBar
      visible
      mode={sentenceMode}
      containerRef={createRef()}
      canReturn
      tapToAdvance
      unitId="sentence"
      onUnitChange={(unit) => asked.push(["unit", unit])}
      onOpenPanel={(panel) => asked.push(["panel", panel])}
      onPrev={says("previous")}
      onNext={says("next")}
      onReturnToCurrent={says("return")}
      canAnnotate
      onHighlight={says("highlight")}
      onUnderline={says("underline")}
      onAddNote={says("note")}
      onExit={says("exit")}
      readAloudAvailable
      readAloudPlaying={false}
      onToggleReadAloud={says("read aloud")}
      {...props}
    />,
  );
  return asked;
}
const open = async (width: number, props?: Parameters<typeof show>[0]) => {
  app = await installAppDom({ width });
  return show(props);
};
const button = (name: string) => app.screen.getByRole<HTMLButtonElement>("button", { name });

test("every control of the wide bar does its own job", async () => {
  const asked = await open(1200);
  const jobs: [string, unknown][] = [
    ["Previous sentence", "previous"],
    ["Next sentence", "next"],
    ["Read aloud", "read aloud"],
    ["Back to current sentence", "return"],
    ["By paragraph", ["unit", "paragraph"]],
    ["Table of contents", ["panel", "toc"]],
    ["Notes", ["panel", "annotations"]],
    ["Reading appearance", ["panel", "appearance"]],
    ["Chat", ["panel", "chat"]],
    ["Exit reading by sentence", "exit"],
  ];
  for (const [name] of jobs) await app.user.click(button(name));
  expect(asked).toEqual(jobs.map(([, job]) => job));
  expect(app.screen.getAllByRole("button")).toHaveLength(jobs.length);
});

test("while the text is still being divided the steps wait; with nowhere to go back to, so does the way back", async () => {
  await open(1200, { canStep: false, canReturn: false, readAloudCanStart: false });
  for (const name of ["Previous sentence", "Next sentence", "Read aloud", "Back to current sentence"])
    expect([name, button(name).disabled]).toEqual([name, true]);
  expect(button("Exit reading by sentence").disabled).toBe(false);
  // Reading that is under way can always be stopped.
  await show({ readAloudCanStart: false, readAloudPlaying: true });
  expect(button("Stop reading aloud").disabled).toBe(false);
  expect(button("Stop reading aloud").getAttribute("aria-pressed")).toBe("true");
  await show({ readAloudAvailable: false });
  expect(app.screen.queryByRole("button", { name: /reading aloud|Read aloud/ }) === null).toBe(true);
});

test("reading by paragraph names its steps so, and its button goes back to sentences", async () => {
  const asked = await open(1200, { unitId: "paragraph", returnPending: true });
  expect(button("Next paragraph")).toBeDefined();
  expect(button("Back to current sentence").getAttribute("aria-pressed")).toBe("true");
  expect(button("By paragraph").getAttribute("aria-pressed")).toBe("true");
  await app.user.click(button("By paragraph"));
  expect(asked).toEqual([["unit", "sentence"]]);
});

test("a narrow window keeps the marks in the bar and the rest in More", async () => {
  const asked = await open(390);
  for (const name of ["Highlight", "Underline", "Add a note", "Exit reading by sentence"])
    await app.user.click(button(name));
  expect(asked).toEqual(["highlight", "underline", "note", "exit"]);
  expect(app.screen.queryByRole("button", { name: "Previous sentence" }) === null).toBe(true);
  expect(app.screen.queryByRole("button", { name: "Back to current sentence" }) === null).toBe(true);
  await app.user.click(button("More actions"));
  await app.user.click(app.screen.getByRole("menuitem", { name: "Next sentence" }));
  await app.user.click(button("More actions"));
  await app.user.click(app.screen.getByRole("menuitem", { name: "Notes" }));
  expect(asked.slice(4)).toEqual(["next", ["panel", "annotations"]]);
});

test("a narrow window brings the way back out of More once a unit waits behind", async () => {
  const asked = await open(390, { returnPending: true, canAnnotate: false });
  await app.user.click(button("Back to current sentence"));
  expect(asked).toEqual(["return"]);
  expect(button("Highlight").disabled).toBe(true);
});

test("a hidden bar is not there", async () => {
  await open(1200, { visible: false });
  expect(app.screen.queryByRole("toolbar") === null).toBe(true);
});
