import { afterEach, beforeEach, expect, test } from "bun:test";
import { useState } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { ReaderFootnotePopover } from "./ReaderFootnotePopover";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(() => app.cleanup());

/** The page behind the note, with the reference that opens it. */
function Page({ foreground }: { foreground?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        1
      </button>
      <button type="button">Elsewhere</button>
      {open && (
        <ReaderFootnotePopover
          anchorRect={null}
          label="Footnote"
          text="A note on the name."
          foreground={foreground}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

const note = () => app.screen.queryByRole("dialog", { name: "Footnote" });
const reference = () => app.screen.getByRole("button", { name: "1" });

for (const foreground of [false, true]) {
  const where = foreground ? "a previewed note" : "a note on the page";

  test(`${where} takes the keyboard, and Escape gives it back to the reference`, async () => {
    await app.render(<Page foreground={foreground} />);
    await app.user.click(reference());
    expect(note()?.textContent).toBe("A note on the name.");
    expect(app.document.activeElement).toBe(note());

    await app.user.keyboard("{Escape}");
    expect(note()).toBeNull();
    expect(app.document.activeElement).toBe(reference());
  });
}

test("the close button and a click beside the note close it, back at the reference", async () => {
  await app.render(<Page />);
  for (const name of ["Close note", "Dismiss note"]) {
    await app.user.click(reference());
    await app.user.click(app.screen.getByRole("button", { name }));
    expect(note()).toBeNull();
    // The click on the scrim or the button left the focus in the note that went.
    expect(app.document.activeElement).toBe(reference());
  }
});

test("Escape in the note stays with it, and focus the reader moved elsewhere is not taken back", async () => {
  let escapes = 0;
  await app.render(<Page />);
  app.document.addEventListener("keydown", (event) => event.key === "Escape" && escapes++);
  await app.user.click(reference());
  app.screen.getByRole("button", { name: "Elsewhere" }).focus();
  await app.user.keyboard("{Escape}");
  expect(note()).toBeNull();
  expect(escapes).toBe(0);
  expect(app.document.activeElement).toBe(app.screen.getByRole("button", { name: "Elsewhere" }));
});
