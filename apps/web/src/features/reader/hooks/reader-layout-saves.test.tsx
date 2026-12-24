/**
 * The reader's layout choices as the desktop app saves them: the pins
 * (`useReaderPins`) and the dock widths (`useReaderPanelSizes`) over the
 * device-local store (`platform/local-store`) and the app's write-failure
 * toasts (`LocalWriteFailureToasts`, mounted as the app mounts it), with only
 * the native store answered (`set_kv`).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { LocalWriteFailureToasts } from "@/components/LocalWriteFailureToasts";
import { withDomainBackup } from "@/platform/domain-write-gate";
import { flushLocalKV, localKV } from "@/platform/local-store";
import { useReaderPanelSizes } from "./useReaderPanelSizes";
import { useReaderPins } from "./useReaderPins";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  // A desktop window, not a phone: the top bar can be pinned.
  Object.defineProperty(app.window, "matchMedia", {
    configurable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
  app.native.answer("set_kv", null);
  // What other suites left in the shared store is not this test's starting point.
  await localKV.setItemAsync("read-aware-reader-pins", JSON.stringify({ header: false, left: false, right: false }));
  await localKV.setItemAsync("read-aware-reader-panel-sizes", JSON.stringify({ toc: 288, chat: 352 }));
});
afterEach(async () => {
  await flushLocalKV().catch(() => {
    // A test's refused write already failed where the test looked at it.
  });
  await app.cleanup();
});

function LayoutHarness() {
  const { pins, togglePin } = useReaderPins("book-dune", true);
  const { sizes, adjust, persist } = useReaderPanelSizes();
  return (
    <>
      <LocalWriteFailureToasts />
      <button type="button" aria-pressed={pins.header} onClick={() => togglePin("header")}>
        Pin the top bar
      </button>
      <button
        type="button"
        onClick={() => {
          adjust("toc", 40);
          persist();
        }}
      >
        Widen the contents
      </button>
      <p>Contents width {sizes.toc}</p>
    </>
  );
}

const pinButton = () => app.screen.getByRole("button", { name: "Pin the top bar" });

test("a pin the store cannot save springs back and is reported once, in the app's words", async () => {
  await app.render(<LayoutHarness />);
  app.native.fail("set_kv", "db/locked", "database is locked");

  await app.user.click(pinButton());

  const toasts = await app.screen.findAllByRole("status");
  await eventually(() => expect(pinButton().getAttribute("aria-pressed")).toBe("false"));
  expect(toasts).toHaveLength(1);
  expect(toasts[0]!.textContent).toContain("Change not saved");
  expect(toasts[0]!.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(toasts[0]!.textContent).not.toContain("database is locked");
});

test("a pin refused while a backup holds the store is reported once", async () => {
  await app.render(<LayoutHarness />);

  await withDomainBackup(async () => {
    await app.user.click(pinButton());
    await app.screen.findAllByRole("status");
    // Every report the refusal makes has arrived by now.
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

  const toasts = app.screen.getAllByRole("status");
  expect(toasts).toHaveLength(1);
  expect(toasts[0]!.textContent).toContain("Another backup operation is in progress.");
  expect(pinButton().getAttribute("aria-pressed")).toBe("false");
  expect(app.native.callsTo("set_kv")).toHaveLength(2);
});

test("a dock width refused while a backup holds the store springs back and is reported once", async () => {
  await app.render(<LayoutHarness />);

  await withDomainBackup(async () => {
    await app.user.click(app.screen.getByRole("button", { name: "Widen the contents" }));
    await app.screen.findAllByRole("status");
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

  const toasts = app.screen.getAllByRole("status");
  expect(toasts).toHaveLength(1);
  expect(toasts[0]!.textContent).toContain("Another backup operation is in progress.");
  expect(app.screen.getByText(/^Contents width/).textContent).toBe("Contents width 288");
});
