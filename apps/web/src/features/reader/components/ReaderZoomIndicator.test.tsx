/** The page's zoom, shown as it changes and kept up with the controls while there is something to undo. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { createZoomFeedback } from "../lib/zoom-feedback";
import { ReaderZoomIndicator } from "./ReaderZoomIndicator";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(() => app.cleanup());

const status = () => app.screen.getByRole("status").textContent;
const names = () => app.screen.queryAllByRole("button").map((button) => button.getAttribute("aria-label"));

async function show(props: { controlsVisible?: boolean; locked?: boolean } = {}) {
  const feedback = createZoomFeedback();
  const asked: string[] = [];
  const render = (next: typeof props) =>
    app.render(
      <ReaderZoomIndicator
        feedback={feedback}
        controlsVisible={false}
        locked={false}
        onToggleLock={() => asked.push("lock")}
        onReset={() => asked.push("reset")}
        {...next}
      />,
    );
  await render(props);
  return { asked, render, zoomTo: (factor: number) => act(async () => feedback.publish(factor)) };
}

test("a zoom shows its percentage, with a lock and the way back to the fit", async () => {
  const { asked, zoomTo } = await show();
  expect(status()).toBe("");
  await zoomTo(1.5);
  expect(status()).toContain("150%");
  await app.user.click(app.screen.getByRole("button", { name: "Lock the zoomed view", pressed: false }));
  await app.user.click(app.screen.getByRole("button", { name: "Reset zoom to fit" }));
  expect(asked).toEqual(["lock", "reset"]);
  // At the fit there is nothing to lock or undo.
  await zoomTo(1);
  expect(status()).toContain("100%");
  expect(names()).toEqual([]);
});

test("the percentage goes once the zoom rests, unless the controls keep a zoomed page's up", async () => {
  const { render, zoomTo } = await show();
  await zoomTo(1.5);
  await app.screen.findByText(/150%/);
  await eventually(() => expect(status()).toBe(""), { timeout: 3000 });
  await render({ controlsVisible: true });
  expect(status()).toContain("150%");
  await render({ controlsVisible: false });
  expect(status()).toBe("");
});

test("a page locked at its fit offers the unlock while the controls show", async () => {
  const { asked, render, zoomTo } = await show({ controlsVisible: true, locked: true });
  await zoomTo(1);
  await render({ controlsVisible: true, locked: true });
  await app.user.click(app.screen.getByRole("button", { name: "Unlock the view", pressed: true }));
  expect(asked).toEqual(["lock"]);
  expect(names()).toEqual(["Unlock the view"]);
});
