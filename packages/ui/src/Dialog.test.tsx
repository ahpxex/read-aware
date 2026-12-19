import { afterEach, beforeEach, expect, test } from "bun:test";
import { installDom, wait, type TestDom } from "../tests/helpers/dom";
import { Dialog } from "./Dialog";

let dom: TestDom;
beforeEach(() => {
  dom = installDom();
});
afterEach(() => dom.cleanup());

const noop = () => {};

function dialogs() {
  return [...dom.document.querySelectorAll<HTMLElement>("[role=dialog]")];
}

function accessibleName(element: HTMLElement): string | null {
  const labelledBy = element.getAttribute("aria-labelledby");
  if (labelledBy) return dom.document.getElementById(labelledBy)?.textContent ?? null;
  return element.getAttribute("aria-label");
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
  const [titled, labelled] = dialogs();
  expect(titled.getAttribute("aria-modal")).toBe("true");
  expect(accessibleName(titled)).toBe("Delete book");
  expect(titled.hasAttribute("aria-label")).toBe(false);
  expect(accessibleName(labelled)).toBe("Book details");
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
  const panel = dialogs()[0];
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
