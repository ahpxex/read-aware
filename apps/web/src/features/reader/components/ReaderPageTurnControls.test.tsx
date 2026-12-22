/** The page-turn buttons at the reader's edges, a panel's drag handle, and the page a book that will not open leaves. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { ReaderFailureView } from "./ReaderFailureView";
import { ReaderPageTurnControls } from "./ReaderPageTurnControls";
import { ReaderResizeHandle } from "./ReaderResizeHandle";

let app: AppDom;
let said: unknown[];
beforeEach(async () => {
  app = await installAppDom();
  said = [];
});
afterEach(() => app.cleanup());
const button = (name: string) => app.screen.getByRole("button", { name });
const say = (what: unknown) => () => said.push(what);

test("each edge's button turns the page its own way", async () => {
  await app.render(<ReaderPageTurnControls visible onPrev={say("back")} onNext={say("on")} />);
  await app.user.click(button("Previous page"));
  await app.user.click(button("Next page"));
  expect(said).toEqual(["back", "on"]);
  await app.render(<ReaderPageTurnControls visible={false} onPrev={say("back")} onNext={say("on")} />);
  expect(app.screen.queryAllByRole("button")).toHaveLength(0);
});

test("a panel's edge follows the pointer from where it was pressed until it is let go", async () => {
  // Pointer capture is the browser's; jsdom has none.
  let held: number | null = null;
  Object.assign(app.window.HTMLElement.prototype, {
    setPointerCapture: (id: number) => (held = id),
    hasPointerCapture: (id: number) => held === id,
    releasePointerCapture: () => (held = null),
  });
  await app.render(
    <ReaderResizeHandle
      edge="left"
      ariaLabel="Resize panel"
      onResize={(delta) => said.push(delta)}
      onCommit={say("kept")}
    />,
  );
  const handle = app.screen.getByRole("separator", { name: "Resize panel" });
  const pointer = (type: string, clientX: number) =>
    act(async () => {
      handle.dispatchEvent(new app.window.PointerEvent(type, { bubbles: true, clientX, pointerId: 1 }));
    });
  await pointer("pointermove", 500);
  expect(said).toEqual([]);
  await pointer("pointerdown", 400);
  expect(app.document.body.style.cursor).toBe("col-resize");
  await pointer("pointermove", 390);
  await pointer("pointermove", 390);
  await pointer("pointermove", 420);
  await pointer("pointerup", 420);
  expect(said).toEqual([-10, 30, "kept"]);
  expect(app.document.body.style.cursor).toBe("");
  await pointer("pointermove", 500);
  expect(said).toHaveLength(3);
});

test("a book that cannot open says so, with what to do about it first", async () => {
  await app.render(
    <ReaderFailureView
      title="This book could not be opened"
      bookTitle="The Road"
      message="The file is missing."
      action={{ label: "Try again", onClick: say("again") }}
      onBack={say("library")}
    />,
  );
  expect(app.screen.getByRole("region", { name: "This book could not be opened" }).textContent).toContain("The Road");
  expect(app.screen.getByRole("alert").textContent).toContain("The file is missing.");
  expect(app.document.activeElement).toBe(button("Try again"));
  await app.user.keyboard("{Enter}");
  await app.user.click(button("Back to library"));
  expect(said).toEqual(["again", "library"]);
  // With nothing to try, the way back is the one to press.
  await app.render(<ReaderFailureView key="lost" title="Gone" message="Protected." onBack={say("library")} />);
  expect(app.document.activeElement).toBe(button("Back to library"));
});
