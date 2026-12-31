import { afterEach, beforeEach, expect, test } from "bun:test";
import { installDom, wait, type TestDom } from "../tests/helpers/dom";
import { Dialog } from "./Dialog";
import { ToastProvider, useToast, type ToastOptions } from "./Toast";

let dom: TestDom;
beforeEach(() => {
  dom = installDom();
});
afterEach(() => dom.cleanup());

function Notifier({ options }: { options: ToastOptions }) {
  const { toast } = useToast();
  return (
    <button type="button" onClick={() => toast(options)}>
      Notify
    </button>
  );
}
const notices = () => dom.screen.queryAllByRole("status");

test("a notice goes by itself, but not while the pointer is over it", async () => {
  await dom.render(
    <ToastProvider>
      <Notifier options={{ description: "Highlight deleted", duration: 120 }} />
    </ToastProvider>,
  );
  await dom.user.click(dom.screen.getByRole("button", { name: "Notify" }));
  await dom.user.hover(notices()[0]!);
  await wait(300);
  expect(notices()).toHaveLength(1);
  await dom.user.unhover(notices()[0]!);
  await wait(1700);
  expect(notices()).toHaveLength(0);
});

test("a notice's action is reached by keyboard from inside a dialog, and gives the focus back", async () => {
  let undone = 0;
  await dom.render(
    <ToastProvider>
      <Dialog open onClose={() => {}} title="Book details">
        <Notifier
          options={{ description: "Highlight deleted", action: { label: "Undo", onClick: () => (undone += 1) } }}
        />
      </Dialog>
    </ToastProvider>,
  );
  // The dialog has taken the focus it takes on opening.
  await wait(60);
  const opener = dom.screen.getByRole("button", { name: "Notify" });
  opener.focus();
  await dom.user.keyboard("{Enter}");
  await dom.user.tab();
  expect(dom.document.activeElement).toBe(dom.screen.getByRole("button", { name: "Undo" }));
  await dom.user.keyboard("{Enter}");
  expect(undone).toBe(1);
  expect(notices()).toHaveLength(0);
  expect(dom.document.activeElement).toBe(opener);
});
