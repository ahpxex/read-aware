/** A report is seen before it is sent or saved, and what was seen is what goes. */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { act } from "react";
import { AppError } from "@read-aware/core";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { DiagnosticsReportDialog } from "../components/DiagnosticsReportDialog";
import * as diagnostics from "../lib/diagnostics";
import { useDiagnosticsReport } from "./useDiagnosticsReport";

const bundle: diagnostics.DiagnosticsBundle = {
  generatedAt: "2026-09-11",
  appVersion: "1",
  platform: "test",
  build: { commit: "abc", mode: "test" },
  environment: { unavailable: "test" },
  timeZone: "UTC",
  utcOffsetMinutes: 0,
  plugins: [],
  language: "en",
  userAgent: "agent",
  logs: [{ name: "app.log", modifiedMs: 0, text: "A LOG LINE", truncated: false }],
  projections: { consistent: true, eventsReplayed: 0, drift: [] },
};
let app: AppDom;
let flow: ReturnType<typeof useDiagnosticsReport>;
const assemble = spyOn(diagnostics, "assembleDiagnosticsBundle");
const save = spyOn(diagnostics, "exportDiagnosticsBundle");
const send = spyOn(diagnostics, "sendDiagnosticsReport");
beforeEach(async () => {
  app = await installAppDom();
  assemble.mockResolvedValue(bundle);
});
afterEach(async () => {
  for (const mock of [assemble, save, send]) mock.mockReset();
  await app.cleanup();
});

function Diagnostics() {
  flow = useDiagnosticsReport();
  return (
    <>
      <button type="button" onClick={() => flow.open("send")}>
        Report a problem
      </button>
      <button type="button" onClick={() => flow.open("export")}>
        Keep a report
      </button>
      <DiagnosticsReportDialog diagnostics={flow} />
    </>
  );
}
/** The dialog leaves with its exit motion. */
const closed = () => eventually(() => expect(app.screen.queryByRole("dialog")).toBeNull());
const press = (name: string) => app.user.click(app.screen.getByRole("button", { name }));

test("the whole report is shown first; leaving it sends nothing", async () => {
  await app.render(<Diagnostics />);
  await press("Report a problem");
  expect(app.screen.getByRole("dialog").textContent).toContain("A LOG LINE");
  await press("Cancel");
  await closed();
  expect(send).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});

test("sending hands over the report that was shown and gives its receipt", async () => {
  send.mockResolvedValue("RECEIPT-1");
  await app.render(<Diagnostics />);
  await press("Report a problem");
  await press("Send");
  expect(send.mock.calls).toEqual([[bundle]]);
  expect(app.screen.getByRole("dialog").textContent).toContain("RECEIPT-1");
  await press("Done");
  await closed();
});

test("a saved report says so; one whose save panel was closed does not", async () => {
  await app.render(<Diagnostics />);
  for (const saved of [false, true]) {
    save.mockResolvedValue(saved);
    await press("Keep a report");
    await press("Save…");
    await closed();
    expect(app.screen.queryByText("Report saved.") !== null).toBe(saved);
  }
  expect(save.mock.calls).toEqual([[bundle], [bundle]]);
});

test("a report that could not be sent stays open to try again", async () => {
  send.mockRejectedValue(new AppError("sync/server", "PRIVATE upload detail"));
  await app.render(<Diagnostics />);
  await press("Report a problem");
  await press("Send");
  expect(flow.report).toMatchObject({ step: "preview" });
  expect(app.document.body.textContent).toContain("Couldn’t send the report");
  expect(app.document.body.textContent).not.toContain("PRIVATE");
});

test("a report closed while it is being gathered does not open later", async () => {
  const gathering = Promise.withResolvers<diagnostics.DiagnosticsBundle>();
  assemble.mockReturnValueOnce(gathering.promise);
  await app.render(<Diagnostics />);
  await press("Report a problem");
  expect(flow.report).toMatchObject({ step: "assembling" });
  await act(async () => flow.close());
  await act(async () => gathering.resolve(bundle));
  expect(flow.report).toBeNull();
});
