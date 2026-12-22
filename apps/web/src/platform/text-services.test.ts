import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import {
  getTextServices,
  openTextApp,
  refreshTextServices,
  startTextServices,
  subscribeTextServices,
  type TextApp,
  type TextServices,
} from "./text-services";

const dictionary: TextApp = { package: "org.dict", activity: "Main", label: "Dictionary", icon: null };
const offered = (patch: Partial<TextServices> = {}): TextServices => ({
  lookUp: false,
  share: true,
  apps: [dictionary],
  ...patch,
});

let dom: AppDom;
let warn: ReturnType<typeof spyOn>;

beforeEach(async () => {
  dom = await installAppDom();
  warn = spyOn(console, "warn").mockImplementation(() => {});
  dom.native.answer("text_services_list", offered());
  await refreshTextServices();
});

afterEach(async () => {
  warn.mockRestore();
  await dom.cleanup();
});

test("every difference in what the system offers reaches the menu; an unchanged list does not", async () => {
  let notified = 0;
  const off = subscribeTextServices(() => void (notified += 1));
  await startTextServices();
  notified = 0;
  const before = getTextServices();
  await refreshTextServices();
  // The same snapshot object, so useSyncExternalStore does not render again.
  expect(getTextServices()).toBe(before);
  expect(notified).toBe(0);

  // Each differs from the usual offer in one respect only.
  const changes: TextServices[] = [
    offered({ share: false }),
    offered({ lookUp: true }),
    offered({ apps: [] }),
    offered({ apps: [{ ...dictionary, label: "Wörterbuch" }] }),
    offered({ apps: [{ ...dictionary, icon: "data:image/png;base64,AA==" }] }),
    offered({ apps: [{ ...dictionary, activity: "Other" }] }),
    offered({ apps: [{ ...dictionary, package: "org.other" }] }),
    offered({ apps: [dictionary, { ...dictionary, package: "org.other" }] }),
  ];
  for (const [index, next] of changes.entries()) {
    dom.native.answer("text_services_list", next);
    await refreshTextServices();
    expect(getTextServices()).toEqual(next);
    expect(notified).toBe(2 * index + 1);
    dom.native.answer("text_services_list", offered());
    await refreshTextServices();
    expect(notified).toBe(2 * index + 2);
  }
  off();
  dom.native.answer("text_services_list", offered({ share: false }));
  await refreshTextServices();
  expect(notified).toBe(2 * changes.length);
});

test("a list that cannot be read keeps the previous one", async () => {
  dom.native.reject("text_services_list", "no window");
  await refreshTextServices();
  expect(getTextServices()).toEqual(offered());
  expect(warn).toHaveBeenCalled();
});

test("an app removed since the list was read is dropped from the menu, and the failure still reaches the caller", async () => {
  dom.native
    .fail("text_service_open", "text-service/unavailable", "gone")
    .answer("text_services_list", offered({ apps: [] }));
  await expect(openTextApp(dictionary, "word")).rejects.toMatchObject({ code: "text-service/unavailable" });
  expect(getTextServices().apps).toEqual([]);
});

test("another failure to open an app does not re-read the list", async () => {
  const reads = dom.native.callsTo("text_services_list").length;
  dom.native.reject("text_service_open", "activity refused");
  await expect(openTextApp(dictionary, "word")).rejects.toMatchObject({ code: "ipc/unknown" });
  expect(dom.native.callsTo("text_services_list")).toHaveLength(reads);
});
