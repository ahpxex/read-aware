import { afterEach, beforeEach, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { AccountDevice } from "@read-aware/core";
import { i18n } from "@/i18n/instance";
import { initI18n } from "@/i18n";
import { deviceKind, orderAccountDevices } from "../lib/account-devices";
import { AccountDevicesGroupView, type AccountDevicesView } from "./AccountDevicesGroupView";

const NOW = Date.parse("2026-12-20T12:00:00.000Z");

function device(id: string, patch: Partial<AccountDevice>): AccountDevice {
  return {
    id,
    name: null,
    platform: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    lastSeenAt: new Date(NOW).toISOString(),
    current: false,
    ...patch,
  };
}

const mac = device("mac", { name: "Ada's MacBook Pro", platform: "macos", current: true });
const phone = device("phone", {
  name: "iPhone",
  platform: "ios",
  lastSeenAt: new Date(NOW - 12 * 60_000).toISOString(),
});
const oldPc = device("pc", { platform: "windows", lastSeenAt: new Date(NOW - 3 * 86_400_000).toISOString() });

let dom: JSDOM;
let root: Root;
let saved: Map<string, PropertyDescriptor | undefined>;

beforeEach(async () => {
  dom = new JSDOM("<!doctype html><div id='root'></div>", { url: "http://localhost", pretendToBeVisual: true });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  await initI18n("en");
  await i18n.changeLanguage("en");
  root = createRoot(dom.window.document.getElementById("root")!);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  dom.window.close();
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

async function render(
  devices: AccountDevicesView,
  overrides: Partial<Parameters<typeof AccountDevicesGroupView>[0]> = {},
) {
  const requested: string[] = [];
  const retries: number[] = [];
  await act(async () =>
    root.render(
      <AccountDevicesGroupView
        devices={devices}
        now={NOW}
        onRetry={() => retries.push(1)}
        confirming={null}
        signingOut={false}
        onRequestSignOut={(entry) => requested.push(entry.id)}
        onCancelSignOut={() => {}}
        onConfirmSignOut={() => {}}
        {...overrides}
      />,
    ),
  );
  return { requested, retries };
}

const rows = () =>
  [...dom.window.document.querySelectorAll("li")].map((row) => [
    row.getAttribute("aria-label"),
    row.querySelectorAll("p")[1]?.textContent,
  ]);

test("each device shows by its name, or unnamed by its platform, with this device marked", async () => {
  const { requested } = await render({ status: "ready", devices: [mac, phone, oldPc] });
  expect(rows()).toEqual([
    ["Ada's MacBook Pro", "macOS · This device"],
    ["iPhone", "iOS · Active 12 minutes ago"],
    ["Windows PC", "Windows · Active 3 days ago"],
  ]);
  const signOut = dom.window.document.querySelector<HTMLButtonElement>("button[aria-label='Sign out iPhone']")!;
  await act(async () => signOut.click());
  expect(requested).toEqual(["phone"]);
  // This device signs out from the account's own row, not from the list.
  expect(dom.window.document.querySelector('li[aria-label="Ada\'s MacBook Pro"] button')).toBeNull();
});

test("a failed read offers a retry only when retrying can help", async () => {
  const { retries } = await render({ status: "failed", message: "Can't reach the server.", retryable: true });
  expect(dom.window.document.body.textContent).toContain("Can't reach the server.");
  const retry = [...dom.window.document.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Try again"),
  );
  await act(async () => retry!.click());
  expect(retries).toEqual([1]);

  await render({ status: "failed", message: "Couldn’t load your devices.", retryable: false });
  expect(
    [...dom.window.document.querySelectorAll("button")].some((button) => button.textContent?.includes("Try again")),
  ).toBe(false);
});

test("this device first, the others as the relay ordered them; each drawn as what it is", () => {
  expect(orderAccountDevices([phone, oldPc, mac]).map((entry) => entry.id)).toEqual(["mac", "phone", "pc"]);
  expect(deviceKind(mac)).toBe("computer");
  expect(deviceKind(phone)).toBe("phone");
  expect(deviceKind({ name: "iPad", platform: "ios" })).toBe("tablet");
  expect(deviceKind({ name: null, platform: "web" })).toBe("browser");
  expect(deviceKind({ name: null, platform: null })).toBe("unknown");
});
