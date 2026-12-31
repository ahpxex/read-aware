import { afterEach, beforeEach, expect, test } from "bun:test";
import { installDom, wait, type TestDom } from "../tests/helpers/dom";
import { Dialog } from "./Dialog";

let dom: TestDom;
beforeEach(() => {
  dom = installDom();
});
afterEach(() => dom.cleanup());

const noop = () => {};

/** The open dialogs, including one still leaving (hidden ones too). */
function dialogs() {
  return dom.screen.queryAllByRole("dialog", { hidden: true });
}

test("an open Dialog is a modal dialog named by its title, or by aria-label without one", async () => {
  await dom.render(
    <>
      <Dialog open onClose={noop} title="Delete book">
        <p>Body</p>
      </Dialog>
      <Dialog open onClose={noop} aria-label="Book details">
        <p>Body</p>
      </Dialog>
    </>,
  );
  // Settled: each has run its enter frame.
  await wait(60);
  const titled = dom.screen.getByRole("dialog", { name: "Delete book" });
  expect(titled.getAttribute("aria-modal")).toBe("true");
  expect(titled.hasAttribute("aria-label")).toBe(false);
  expect(dom.screen.getByRole("dialog", { name: "Book details" })).toBeDefined();
});

test("the Dialog animates in, takes focus, and after closing animates out and unmounts", async () => {
  // The enter frame was cancelled by the re-render it caused, so the panel
  // never reached its visible state (00e77fa7).
  const render = (open: boolean) =>
    dom.render(
      <Dialog open={open} onClose={noop} title="Delete book">
        <p>Body</p>
      </Dialog>,
    );
  await render(false);
  expect(dialogs()).toEqual([]);

  await render(true);
  const panel = dom.screen.getByRole("dialog", { name: "Delete book", hidden: true });
  await wait(60);
  expect(panel.classList.contains("opacity-100")).toBe(true);
  expect(dom.document.activeElement).toBe(panel);

  await render(false);
  // Still mounted for its exit transition, already on its way out.
  expect(dialogs()).toEqual([panel]);
  expect(panel.classList.contains("opacity-0")).toBe(true);
  await wait(300);
  expect(dialogs()).toEqual([]);
});

test("a control focused before the Dialog has animated in keeps the focus", async () => {
  // The panel took the focus back a frame after it opened, so a key pressed on
  // a control reached in that frame went nowhere.
  await dom.render(
    <Dialog open onClose={noop} title="Rate book">
      <button type="button">Four stars</button>
    </Dialog>,
  );
  const control = dom.screen.getByRole("button", { name: "Four stars" });
  control.focus();
  await wait(60);
  expect(dom.screen.getByRole("dialog", { name: "Rate book" }).classList.contains("opacity-100")).toBe(true);
  expect(dom.document.activeElement).toBe(control);
});

test("the page behind an open Dialog does not scroll, and gets its own overflow back after", async () => {
  dom.document.body.style.overflow = "scroll";
  const render = (first: boolean, second: boolean) =>
    dom.render(
      <>
        <Dialog open={first} onClose={noop} title="Settings">
          <p>Body</p>
        </Dialog>
        <Dialog open={second} onClose={noop} title="Confirm">
          <p>Body</p>
        </Dialog>
      </>,
    );
  await render(true, false);
  expect(dom.document.body.style.overflow).toBe("hidden");

  // A dialog over a dialog: closing the top one keeps the page locked.
  await render(true, true);
  await render(true, false);
  await wait(300);
  expect(dom.document.body.style.overflow).toBe("hidden");

  await render(false, false);
  await wait(300);
  expect(dom.document.body.style.overflow).toBe("scroll");
});

test("dialogs that close together, in either order, give the page its overflow back", async () => {
  dom.document.body.style.overflow = "scroll";
  const render = (first: boolean, second: boolean) =>
    dom.render(
      <>
        <Dialog open={first} onClose={noop} title="Settings">
          <p>Body</p>
        </Dialog>
        <Dialog open={second} onClose={noop} title="Confirm">
          <p>Body</p>
        </Dialog>
      </>,
    );
  await render(true, false);
  await render(true, true);
  // Leaving the page closes both at once.
  await render(false, false);
  await wait(300);
  expect(dialogs()).toEqual([]);
  expect(dom.document.body.style.overflow).toBe("scroll");

  // The lower one closing first, while the upper one is still open.
  await render(true, false);
  await render(true, true);
  await render(false, true);
  await wait(300);
  expect(dom.document.body.style.overflow).toBe("hidden");
  await render(false, false);
  await wait(300);
  expect(dom.document.body.style.overflow).toBe("scroll");
});

test("Tab stays inside the Dialog, and closing it gives the focus back to what opened it", async () => {
  const render = (open: boolean) =>
    dom.render(
      <>
        <button type="button">Remove</button>
        <button type="button">Library</button>
        <Dialog open={open} onClose={noop} title="Remove book?">
          <button type="button">Keep book</button>
          <button type="button" disabled>
            Not yet
          </button>
          <button type="button">Remove book</button>
        </Dialog>
      </>,
    );
  const button = (name: string) => dom.screen.getByRole("button", { name });
  await render(false);
  button("Remove").focus();
  await render(true);
  await wait(60);
  expect(dom.document.activeElement).toBe(dom.screen.getByRole("dialog", { name: "Remove book?" }));

  await dom.user.tab();
  expect(dom.document.activeElement).toBe(button("Keep book"));
  await dom.user.tab();
  expect(dom.document.activeElement).toBe(button("Remove book"));
  await dom.user.tab();
  expect(dom.document.activeElement).toBe(button("Keep book"));
  await dom.user.tab({ shift: true });
  expect(dom.document.activeElement).toBe(button("Remove book"));

  await render(false);
  expect(dom.document.activeElement).toBe(button("Remove"));
});

test("a field that takes the focus as the Dialog opens does not hide what opened it", async () => {
  const render = (open: boolean) =>
    dom.render(
      <>
        <button type="button">Rename</button>
        <Dialog open={open} onClose={noop} title="Rename collection">
          <input aria-label="Name" autoFocus />
        </Dialog>
      </>,
    );
  await render(false);
  dom.screen.getByRole("button", { name: "Rename" }).focus();
  await render(true);
  await wait(60);
  expect(dom.document.activeElement).toBe(dom.screen.getByRole("textbox", { name: "Name" }));
  await render(false);
  expect(dom.document.activeElement).toBe(dom.screen.getByRole("button", { name: "Rename" }));
});

test("with what opened it gone, the focus goes to what is nearest", async () => {
  const render = (open: boolean, books: string[]) =>
    dom.render(
      <>
        {books.map((book) => (
          <button key={book} type="button">
            {book}
          </button>
        ))}
        <Dialog open={open} onClose={noop} title="Remove book?">
          <button type="button">Remove book</button>
        </Dialog>
      </>,
    );
  await render(false, ["Walden", "Emma", "Ulysses"]);
  dom.screen.getByRole("button", { name: "Emma" }).focus();
  await render(true, ["Walden", "Emma", "Ulysses"]);
  await wait(60);
  await render(false, ["Walden", "Ulysses"]);
  expect(dom.document.activeElement).toBe(dom.screen.getByRole("button", { name: "Ulysses" }));
});

test("a Dialog over a Dialog has the keyboard, and hands it down; one in place of another goes back to the page", async () => {
  const render = (first: boolean, second: boolean) =>
    dom.render(
      <>
        <button type="button">Edit</button>
        <Dialog open={first} onClose={noop} title="Book details">
          <button type="button">Remove…</button>
        </Dialog>
        <Dialog open={second} onClose={noop} title="Remove book?">
          <button type="button">Remove book</button>
        </Dialog>
      </>,
    );
  const button = (name: string) => dom.screen.getByRole("button", { name });
  await render(false, false);
  button("Edit").focus();
  await render(true, false);
  await wait(60);
  button("Remove…").focus();
  await render(true, true);
  await wait(60);
  await dom.user.tab();
  await dom.user.tab();
  expect(dom.document.activeElement).toBe(button("Remove book"));
  await render(true, false);
  expect(dom.document.activeElement).toBe(button("Remove…"));

  // The details give way to the question, whose answer leads back to the page.
  await render(false, true);
  await wait(60);
  expect(dom.document.activeElement).toBe(dom.screen.getByRole("dialog", { name: "Remove book?" }));
  await render(false, false);
  expect(dom.document.activeElement).toBe(button("Edit"));
});

test("a step that gives way to the next one leaves the keyboard in the Dialog", async () => {
  const render = (step: "ask" | "wait") =>
    dom.render(
      <>
        <button type="button">Sign in</button>
        <Dialog open onClose={noop} title="Connect account">
          {step === "ask" ? <button type="button">Continue</button> : <p>Checking…</p>}
        </Dialog>
      </>,
    );
  await render("ask");
  await wait(60);
  dom.screen.getByRole("button", { name: "Continue" }).focus();
  // The reader's focus is noted as the Dialog draws.
  await render("ask");
  await render("wait");
  expect(dom.document.activeElement).toBe(dom.screen.getByRole("dialog", { name: "Connect account" }));
});
