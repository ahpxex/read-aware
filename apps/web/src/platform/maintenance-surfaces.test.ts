import { afterEach, expect, spyOn, test } from "bun:test";
import { HOST_MAINTENANCE_SURFACES } from "@read-aware/core";
import { desktopStartup } from "./desktop-startup";
import { nativeDataLocation } from "./data-location";
import * as environment from "./environment";
import { unavailableMaintenanceSurface } from "./maintenance-surfaces";

const spies: { mockRestore(): void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

function device(os: "desktop" | "android" | "ios") {
  spies.push(
    spyOn(environment, "isTauri").mockReturnValue(true),
    spyOn(environment, "isMobileOS").mockReturnValue(os !== "desktop"),
    spyOn(environment, "isIOS").mockReturnValue(os === "ios"),
  );
}

test("a desktop renders every maintenance control", () => {
  device("desktop");
  expect(HOST_MAINTENANCE_SURFACES.map(unavailableMaintenanceSurface)).toEqual(
    HOST_MAINTENANCE_SURFACES.map(() => null),
  );
});

test("a phone leaves out the data location, and iOS the updater, with permanent codes", () => {
  device("android");
  const android = Object.fromEntries(HOST_MAINTENANCE_SURFACES.map((s) => [s, unavailableMaintenanceSurface(s)]));
  expect(android).toMatchObject({ "data-location": "platform/desktop-only", updates: null });
  expect(Object.values(android).filter(Boolean)).toHaveLength(1);
  for (const spy of spies.splice(0)) spy.mockRestore();
  device("ios");
  const ios = Object.fromEntries(HOST_MAINTENANCE_SURFACES.map((s) => [s, unavailableMaintenanceSurface(s)]));
  expect(ios).toMatchObject({ "data-location": "platform/desktop-only", updates: "update/unavailable" });
  expect(Object.values(ios).filter(Boolean)).toHaveLength(2);
});

test("desktop-only reads say so on a phone instead of asking to wait", async () => {
  device("android");
  await expect(nativeDataLocation.read()).rejects.toMatchObject({ code: "platform/desktop-only", retryable: false });
  await expect(desktopStartup.read()).rejects.toMatchObject({ code: "platform/desktop-only", retryable: false });
});
