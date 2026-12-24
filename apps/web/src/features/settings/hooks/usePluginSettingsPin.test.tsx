/**
 * Pinning a plugin's settings page to the Settings rail as the desktop app
 * saves it: `usePluginSettingsPin` over the device-local store
 * (`platform/local-store`) and the app's write-failure toasts
 * (`LocalWriteFailureToasts`, mounted as the app mounts it), with only the
 * native store answered (`set_kv`).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { LocalWriteFailureToasts } from "@/components/LocalWriteFailureToasts";
import { withDomainBackup } from "@/platform/domain-write-gate";
import { flushLocalKV, localKV } from "@/platform/local-store";
import { usePluginSettingsPin } from "./usePluginSettingsPin";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  app.native.answer("set_kv", null);
  // What other suites left in the shared store is not this test's starting point.
  await localKV.setItemAsync("read-aware-plugins-pinned-settings", JSON.stringify([]));
});
afterEach(async () => {
  await flushLocalKV().catch(() => {
    // A test's refused write already failed where the test looked at it.
  });
  await app.cleanup();
});

function PinHarness() {
  const { pinned, toggle } = usePluginSettingsPin("rss-reader");
  return (
    <>
      <LocalWriteFailureToasts />
      <button type="button" aria-pressed={pinned} onClick={toggle}>
        Pin RSS Reader
      </button>
    </>
  );
}

const pinButton = () => app.screen.getByRole("button", { name: "Pin RSS Reader" });
/** Lets every report a refusal makes arrive before the toasts are counted. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("a pin refused while a backup holds the store is reported once", async () => {
  await app.render(<PinHarness />);

  await withDomainBackup(async () => {
    await app.user.click(pinButton());
    await app.screen.findAllByRole("status");
    await settle();
  });

  const toasts = app.screen.getAllByRole("status");
  expect(toasts).toHaveLength(1);
  expect(toasts[0]!.textContent).toContain("Another backup operation is in progress.");
  expect(pinButton().getAttribute("aria-pressed")).toBe("false");
});

test("a pin the native store refuses is reported once, in the app's words", async () => {
  await app.render(<PinHarness />);
  app.native.fail("set_kv", "db/locked", "database is locked");

  await app.user.click(pinButton());
  await app.screen.findAllByRole("status");
  await settle();

  const toasts = app.screen.getAllByRole("status");
  expect(toasts).toHaveLength(1);
  expect(toasts[0]!.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(toasts[0]!.textContent).not.toContain("database is locked");
});
