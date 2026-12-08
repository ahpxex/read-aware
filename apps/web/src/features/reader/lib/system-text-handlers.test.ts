import { describe, expect, test } from "bun:test";
import type { LookUpRequest } from "../../../platform/text-services";
import { bindSystemTextHandlers, type SystemTextPassage, type SystemTextPorts } from "./system-text-handlers";

function ports(calls: string[], requests: LookUpRequest[] = []): SystemTextPorts {
  return {
    lookUpText: async (request) => {
      requests.push(request);
      calls.push(`lookUp:${request.text}`);
    },
    shareText: async (text) => {
      calls.push(`share:${text}`);
    },
    openTextApp: async (app, text) => {
      calls.push(`open:${app.package}:${text}`);
    },
    placementOf: () => ({ anchor: { left: 10, top: 20, width: 30, height: 12 } }),
    fail: (key) => {
      calls.push(`fail:${key}`);
    },
  };
}

describe("system text handlers", () => {
  test("keep the passage they were made for after the surface's passage is gone", async () => {
    let current: SystemTextPassage | null = {
      text: "ineffable",
      cfiRange: "epubcfi(/6/4!/4/2,/1:0,/1:9)",
      anchorRect: null,
    };
    const calls: string[] = [];
    const requests: LookUpRequest[] = [];
    // A menu binds its handlers while its passage is selected…
    const handlers = bindSystemTextHandlers(current, ports(calls, requests));
    // …then the selection is cleared before the dialog's "Use the system dictionary" runs.
    current = null;
    expect(current).toBeNull();
    handlers.lookUp();
    handlers.share();
    await Promise.resolve();
    expect(calls).toEqual(["lookUp:ineffable", "share:ineffable"]);
    expect(requests[0]?.anchor).toEqual({ left: 10, top: 20, width: 30, height: 12 });
  });

  test("bound to no passage, they do nothing", async () => {
    const calls: string[] = [];
    const handlers = bindSystemTextHandlers(null, ports(calls));
    handlers.lookUp();
    handlers.share();
    handlers.openApp({ package: "p", activity: "a", label: "App", icon: null });
    await Promise.resolve();
    expect(calls).toEqual([]);
  });

  test("a failed lookup is reported", async () => {
    const calls: string[] = [];
    const failing = { ...ports(calls), lookUpText: () => Promise.reject(new Error("no window")) };
    bindSystemTextHandlers({ text: "word", cfiRange: null, anchorRect: null }, failing).lookUp();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual(["fail:textServices.lookUpFailed"]);
  });
});
