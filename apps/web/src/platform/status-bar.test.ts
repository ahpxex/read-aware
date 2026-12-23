/**
 * Hiding the status bar must not move the page (issue #70): should iOS take
 * back `env(safe-area-inset-top)` with the bar, the inset it had is held in
 * `--ra-safe-top-full`. And the system bars' icons suit the surface behind them.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { setStatusBarHidden, setSystemBarSurface } from "./status-bar";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  app.native.answer("set_status_bar_hidden", null);
  app.native.answer("set_system_bars_dark", null);
});
afterEach(async () => {
  await setStatusBarHidden(false);
  await setSystemBarSurface({ app: false, page: null });
  await app.cleanup();
});

const IPAD = "Mozilla/5.0 (iPad; CPU OS 19_0 like Mac OS X) AppleWebKit/605.1.15";
const ANDROID = "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/101.0.0.0";
const device = (userAgent: string) =>
  Object.defineProperty(app.window.navigator, "userAgent", { configurable: true, value: userAgent });
function turn(width: number, height: number, inset: number) {
  Object.defineProperties(app.window, {
    innerWidth: { configurable: true, value: width },
    innerHeight: { configurable: true, value: height },
  });
  app.window.document.documentElement.style.setProperty("--ra-safe-top", `${inset}px`);
  app.window.dispatchEvent(new app.window.Event("resize"));
}
const held = () => app.window.document.documentElement.style.getPropertyValue("--ra-safe-top-full");

test("an iPad keeps the room of the status bar it hides", async () => {
  device(IPAD);
  turn(834, 1194, 24);
  await setStatusBarHidden(true);
  expect(app.native.calls.at(-1)).toMatchObject({ command: "set_status_bar_hidden", args: { hidden: true } });
  // Where the inset goes with the bar, the resize that brings must not drop what is held.
  turn(834, 1194, 0);
  expect(held()).toBe("max(var(--ra-safe-top), 24px)");
});

test("turning the device while the bar is hidden uses the inset of that orientation", async () => {
  device(IPAD);
  turn(1194, 834, 20);
  await setStatusBarHidden(true);
  await setStatusBarHidden(false);
  turn(834, 1194, 32);
  await setStatusBarHidden(true);
  turn(1194, 834, 0);
  expect(held()).toBe("max(var(--ra-safe-top), 20px)");
});

test("Android's shell reports the inset itself", async () => {
  device(ANDROID);
  turn(1194, 834, 24);
  await setStatusBarHidden(true);
  expect(held()).toBe("");
});

test("the bars follow the app's theme, and the book page's paper while it fills the screen", async () => {
  device(ANDROID);
  const styles = () =>
    app.native.calls.filter((call) => call.command === "set_system_bars_dark").map((call) => call.args);
  await setSystemBarSurface({ app: true });
  // A light page read immersively under a dark app, then the controls again.
  await setSystemBarSurface({ page: false });
  await setSystemBarSurface({ page: null });
  // The theme settles again without changing: nothing to tell the shell.
  await setSystemBarSurface({ app: true });
  expect(styles()).toEqual([{ dark: true }, { dark: false }, { dark: true }]);
});

test("a style the shell refused is sent again next time", async () => {
  device(ANDROID);
  await setSystemBarSurface({ app: false });
  app.native.fail("set_system_bars_dark", "internal");
  await setSystemBarSurface({ app: true });
  app.native.answer("set_system_bars_dark", null);
  await setSystemBarSurface({ app: true });
  expect(app.native.calls.at(-1)).toMatchObject({ command: "set_system_bars_dark", args: { dark: true } });
});
