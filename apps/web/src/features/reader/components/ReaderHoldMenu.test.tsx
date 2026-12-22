/** The touch reader's hold menu once the finger has lifted: a row of actions worked by taps. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createRef } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import type { HoldMenuState } from "../hooks/useReaderHoldMenu";
import { ReaderHoldMenu } from "./ReaderHoldMenu";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(() => app.cleanup());

const resting: HoldMenuState = { anchor: { x: 200, y: 300 }, sliding: false, hovered: null, moreOpen: false };

async function show(state: HoldMenuState) {
  const asked: unknown[] = [];
  await app.render(
    <>
      <button type="button">The page</button>
      <ReaderHoldMenu
        state={state}
        title="Read by sentence"
        actions={[
          { id: "copy", label: "Copy", icon: null, run: () => asked.push("copy") },
          { id: "highlight", label: "Highlight", icon: null, pressed: true, run: () => asked.push("highlight") },
          { id: "note", label: "Add note", icon: null, disabled: true, run: () => asked.push("note") },
        ]}
        moreLabel="More actions"
        moreItems={[{ label: "Table of contents", onClick: () => asked.push("contents") }]}
        menuRef={createRef()}
        onMoreOpenChange={(open) => asked.push(["more", open])}
        onClose={() => asked.push("close")}
      />
    </>,
  );
  return asked;
}
const button = (name: string) => app.screen.getByRole("button", { name });

test("closed, nothing shows", async () => {
  await show({ ...resting, anchor: null });
  expect(app.screen.queryByRole("toolbar") === null).toBe(true);
});

test("a tap on an action closes the menu and runs it; one that cannot run does neither", async () => {
  const asked = await show(resting);
  expect(app.screen.getByRole("toolbar", { name: "Read by sentence" })).toBeDefined();
  expect(button("Highlight").getAttribute("aria-pressed")).toBe("true");
  await app.user.click(button("Copy"));
  expect(asked).toEqual(["close", "copy"]);
  await app.user.click(button("Add note"));
  expect(asked).toEqual(["close", "copy"]);
});

test("a tap elsewhere closes a resting menu, but not one the finger is still choosing in", async () => {
  const asked = await show(resting);
  await app.user.click(button("The page"));
  expect(asked).toEqual(["close"]);
  const sliding = await show({ ...resting, sliding: true, hovered: 0 });
  await app.user.click(button("The page"));
  expect(sliding).toEqual([]);
});

test("the action under a sliding finger is named above the row, More included", async () => {
  await show({ ...resting, sliding: true, hovered: 1 });
  expect(app.screen.getByText("Highlight")).toBeDefined();
  await show({ ...resting, sliding: true, hovered: 3 });
  expect(app.screen.getByText("More actions")).toBeDefined();
});

test("More opens the second tier, whose items close the menu and run", async () => {
  const asked = await show(resting);
  await app.user.click(button("More actions"));
  expect(asked).toEqual([["more", true]]);
  const open = await show({ ...resting, moreOpen: true });
  expect(button("More actions").getAttribute("aria-expanded")).toBe("true");
  await app.user.click(app.screen.getByRole("menuitem", { name: "Table of contents" }));
  expect(open.filter((entry) => entry === "contents")).toEqual(["contents"]);
  expect(open).toContain("close");
});
