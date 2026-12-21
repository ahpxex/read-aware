import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { VOLUME_STEP_EVENT } from "@/platform/volume-keys";
import { installNativeShell } from "@tests/helpers/native-shell";
import { useVolumeKeySteps, volumeStep } from "./useVolumeKeySteps";

test("the direction preference decides which volume key reads on", () => {
  expect(volumeStep("next", "down-forward")).toBe(1);
  expect(volumeStep("prev", "down-forward")).toBe(-1);
  expect(volumeStep("next", "up-forward")).toBe(-1);
  expect(volumeStep("prev", "up-forward")).toBe(1);
});

// The Android shell consumes captured presses before the page sees them, so a
// claim held while a text field has focus leaves the volume buttons dead: no
// step and no volume. The claim follows focus instead.
test("a text field taking focus hands the volume keys back, and leaving it takes them again", async () => {
  const dom = new JSDOM(
    "<div id='root'></div><textarea id='note'></textarea><div id='composer' contenteditable='true'></div><button id='plain'>ok</button>",
    { url: "http://localhost" },
  );
  // The claim reaches the shell only on Android.
  Object.defineProperty(dom.window.navigator, "userAgent", {
    value: "Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/140 Mobile",
  });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const native = installNativeShell().answer("set_volume_key_capture", null);
  const captures = () =>
    native.callsTo("set_volume_key_capture").map((args) => (args as { captured: boolean }).captured);
  const steps: number[] = [];
  function Harness() {
    useVolumeKeySteps(true, (step) => steps.push(step));
    return null;
  }
  const document = dom.window.document;
  const press = () => dom.window.dispatchEvent(new dom.window.CustomEvent(VOLUME_STEP_EVENT, { detail: "next" }));
  const root = createRoot(document.getElementById("root")!);
  try {
    await act(async () => root.render(createElement(Harness)));
    expect(captures()).toEqual([true]);
    press();
    expect(steps).toEqual([1]);

    // Into the note editor: the claim is released, so the press is the system's.
    (document.getElementById("note") as HTMLTextAreaElement).focus();
    expect(captures()).toEqual([true, false]);
    press();
    expect(steps).toEqual([1]);

    // Back to the page: the keys step again.
    (document.getElementById("note") as HTMLTextAreaElement).blur();
    expect(captures()).toEqual([true, false, true]);
    press();
    expect(steps).toEqual([1, 1]);

    // A contenteditable composer counts as a text field too.
    (document.getElementById("composer") as HTMLElement).focus();
    expect(captures()).toEqual([true, false, true, false]);
    press();
    expect(steps).toEqual([1, 1]);

    // Focus moving to a plain control re-arms the claim.
    (document.getElementById("plain") as HTMLButtonElement).focus();
    expect(captures()).toEqual([true, false, true, false, true]);
    press();
    expect(steps).toEqual([1, 1, 1]);

    await act(async () => root.unmount());
    expect(captures().at(-1)).toBe(false);
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
    native.restore();
  }
});
