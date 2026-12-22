/**
 * A row of a notes list under a finger: swiped left it uncovers Delete, and
 * the next touch elsewhere only covers it again. The list the rows are in is
 * the scope of that touch (`data-swipe-reveal-scope`).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { NotesListRow } from "./AnnotationRow";

let app: AppDom;
let asked: string[];
beforeEach(async () => {
  app = await installAppDom();
  asked = [];
  await app.render(
    <>
      <button type="button" onClick={() => asked.push("elsewhere")}>
        Elsewhere
      </button>
      <div data-swipe-reveal-scope>
        {["Sietch", "Arrakeen"].map((name) => (
          <NotesListRow
            key={name}
            onOpen={() => asked.push(`open ${name}`)}
            deleteLabel={`Delete ${name}`}
            onDelete={() => asked.push(`delete ${name}`)}
          >
            {name}
          </NotesListRow>
        ))}
      </div>
    </>,
  );
});
afterEach(() => app.cleanup());

const row = (name: string) => app.screen.getByRole("button", { name });
/** The Delete a swipe uncovers; a screen reader has the row's own instead, so it is found by its words. */
const uncovered = () => app.screen.queryByText("Delete");
let clock = 0;
async function touch(target: Element, type: string, x: number, y = 0, fingers = 1) {
  const event = new app.window.Event(type, { bubbles: true, cancelable: true });
  const point = { identifier: 1, clientX: x, clientY: y };
  const down =
    type === "touchend" || type === "touchcancel" ? [] : [point, { ...point, identifier: 2 }].slice(0, fingers);
  Object.defineProperties(event, {
    touches: { value: down },
    changedTouches: { value: [point] },
    timeStamp: { value: (clock += 200) },
  });
  await act(async () => target.dispatchEvent(event));
  return event;
}
/** Swipes a row from 300 to `to`, slowly enough that where it is decides, not how fast. */
async function swipe(name: string, to: number, end = "touchend") {
  await touch(row(name), "touchstart", 300);
  await touch(row(name), "touchmove", 300 + Math.sign(to - 300) * 10);
  const moved = await touch(row(name), "touchmove", to);
  await touch(row(name), "touchmove", to);
  await touch(row(name), end, to);
  return moved;
}

test("a row swiped left uncovers Delete, which deletes it", async () => {
  // The swipe is the row's: the list does not scroll under it.
  expect((await swipe("Sietch", 200)).defaultPrevented).toBe(true);
  await app.user.click(uncovered()!);
  expect(asked).toEqual(["delete Sietch"]);
});

test("a short swipe falls back, and so does one the system takes over", async () => {
  await swipe("Sietch", 270);
  expect(uncovered() === null).toBe(true);
  await swipe("Sietch", 200, "touchcancel");
  expect(uncovered() === null).toBe(true);
  await app.user.click(row("Sietch"));
  expect(asked).toEqual(["open Sietch"]);
});

test("a finger moving down the list scrolls it, and two fingers swipe nothing", async () => {
  await touch(row("Sietch"), "touchstart", 300);
  const scrolled = await touch(row("Sietch"), "touchmove", 290, 60);
  await touch(row("Sietch"), "touchmove", 200, 60);
  await touch(row("Sietch"), "touchend", 200, 60);
  expect(scrolled.defaultPrevented).toBe(false);
  expect(uncovered() === null).toBe(true);
  await touch(row("Sietch"), "touchstart", 300, 0, 2);
  await touch(row("Sietch"), "touchmove", 200, 0, 2);
  expect(uncovered() === null).toBe(true);
});

test("a flick opens a row it has barely moved", async () => {
  await touch(row("Sietch"), "touchstart", 300);
  clock -= 190;
  await touch(row("Sietch"), "touchmove", 290);
  clock -= 190;
  await touch(row("Sietch"), "touchmove", 275);
  clock -= 190;
  await touch(row("Sietch"), "touchend", 275);
  expect(uncovered() !== null).toBe(true);
});

test("an open row swiped right, or tapped, covers Delete again without opening", async () => {
  await swipe("Sietch", 200);
  await swipe("Sietch", 380);
  expect(uncovered() === null).toBe(true);
  await swipe("Sietch", 200);
  await app.user.click(row("Sietch"));
  expect(uncovered() === null).toBe(true);
  expect(asked).toEqual([]);
});

test("a tap on another row only closes the open one; elsewhere the tap does its own job too", async () => {
  await swipe("Sietch", 200);
  await app.user.click(row("Arrakeen"));
  expect(uncovered() === null).toBe(true);
  expect(asked).toEqual([]);
  // The next tap is that row's again.
  await app.user.click(row("Arrakeen"));
  expect(asked).toEqual(["open Arrakeen"]);

  await swipe("Sietch", 200);
  await app.user.click(row("Elsewhere"));
  expect(uncovered() === null).toBe(true);
  expect(asked).toEqual(["open Arrakeen", "elsewhere"]);
});
