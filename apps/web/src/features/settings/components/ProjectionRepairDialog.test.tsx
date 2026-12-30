import { expect, mock, spyOn, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot } from "react-dom/client";
if (process.env.PROJECTION_REPAIR_UI_CASE === "1") {
  test("mounted host UI requires an explicit repair click and keeps the reload prompt after caller cancellation", async () => {
    const dom = new JSDOM("<!doctype html><div id='root'></div>", { url: "http://localhost", pretendToBeVisual: true });
    for (const [key, value] of Object.entries({
      window: dom.window,
      document: dom.window.document,
      navigator: dom.window.navigator,
      localStorage: dom.window.localStorage,
      Node: dom.window.Node,
      Element: dom.window.Element,
      HTMLElement: dom.window.HTMLElement,
      IS_REACT_ACT_ENVIRONMENT: true,
    }))
      Object.defineProperty(globalThis, key, { configurable: true, value });
    let writes = 0;
    const native = Promise.withResolvers<void>();
    mock.module("../lib/projection-repair-apply", () => ({
      applyProjectionRepair: async () => {
        writes++;
        await native.promise;
      },
    }));
    const { hostDiagnostics, hostProjectionRepairFlow } = await import("@/services/diagnostics");
    const { workspace } = await import("@/services/workspace");
    const { initI18n } = await import("@/i18n");
    const { useProjectionRepair } = await import("../hooks/useProjectionRepair");
    const { ProjectionRepairDialog } = await import("./ProjectionRepairDialog");
    function Repair() {
      const repair = useProjectionRepair();
      return (
        <>
          <button type="button" disabled={repair.state !== null} onClick={repair.open}>
            Check
          </button>
          <ProjectionRepairDialog repair={repair} />
        </>
      );
    }
    spyOn(workspace, "navigate").mockResolvedValue({ status: "completed" } as never);
    spyOn(hostDiagnostics, "verifyProjections").mockResolvedValue({
      scope: "event-projections",
      checkedAt: "2026-09-12",
      consistent: false,
      eventsReplayed: 4,
      driftedTables: 1,
      onlyLiveRows: 2,
      onlyReplayedRows: 3,
    });
    await initI18n("en");
    const root = createRoot(document.getElementById("root")!);
    await act(async () => {
      root.render(<Repair />);
    });
    const button = (name: string) =>
      Array.from(document.querySelectorAll("button")).find((candidate) => candidate.textContent === name)!;
    // The reader's own press opens the same report, and leaving it changes nothing.
    await act(async () => {
      button("Check").click();
      await Bun.sleep(0);
    });
    expect(document.body.textContent).toContain("doesn’t match the history of your changes");
    await act(async () => {
      button("Done").click();
      await Bun.sleep(0);
    });
    expect(writes).toBe(0);
    expect(button("Check").disabled).toBe(false);

    const caller = new AbortController();
    let request!: Promise<unknown>;
    await act(async () => {
      request = hostProjectionRepairFlow.request({ action: "repair" }, caller.signal).catch((error) => error);
      await Bun.sleep(0);
    });
    expect(writes).toBe(0);
    expect(document.body.textContent).toContain("doesn’t match the history of your changes");
    const confirm = button("Repair");
    expect(confirm).toBeDefined();
    await act(async () => {
      confirm.click();
      await Bun.sleep(0);
    });
    expect(writes).toBe(1);
    expect(document.body.textContent).toContain("Repairing your library…");
    await act(async () => {
      caller.abort();
      native.resolve();
      await request;
      await Bun.sleep(0);
    });
    expect(document.body.textContent).toContain("new changes aren’t saved until you do");
    expect(document.body.textContent).toContain("Reload app");
    await act(async () => {
      root.unmount();
    });
    dom.window.close();
  });
} else {
  test("isolated projection repair confirmation UI", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, PROJECTION_REPAIR_UI_CASE: "1" },
      stdout: "ignore",
      stderr: "pipe",
    });
    const output = await new Response(child.stderr).text();
    expect(await child.exited, output).toBe(0);
    expect(output).toContain("1 pass");
  });
}
