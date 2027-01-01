import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { projectionRepair } from "@/services/diagnostics";
import * as repairs from "../lib/projection-repair-apply";
import { useProjectionRepair } from "../hooks/useProjectionRepair";
import { ProjectionRepairDialog } from "./ProjectionRepairDialog";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  app.native.answer("verify_projections", {
    consistent: false,
    eventsReplayed: 4,
    drift: [{ table: "books", onlyLive: 2, onlyReplayed: 3, samples: [] }],
  });
});
afterEach(async () => {
  mock.restore();
  await app.cleanup();
});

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
const press = (name: string) => app.user.click(app.screen.getByRole("button", { name }));

test("only the reader's press repairs, and the prompt to reload outlives the settings page", async () => {
  const repaired = Promise.withResolvers<void>();
  const apply = spyOn(repairs, "applyProjectionRepair").mockImplementation(() => repaired.promise);
  await app.render(<Repair />);
  await press("Check");
  expect(app.screen.getByRole("dialog").textContent).toContain("doesn’t match the history of your changes");
  await press("Done");
  expect(apply).not.toHaveBeenCalled();
  expect(projectionRepair.snapshot()).toBeNull();

  await press("Check");
  await press("Repair");
  expect(apply).toHaveBeenCalledTimes(1);
  expect(app.screen.getByRole("dialog").textContent).toContain("Repairing your library…");
  await app.render(<p>Another page</p>);
  await act(async () => repaired.resolve());
  await app.render(<Repair />);
  expect(app.screen.getByRole("dialog").textContent).toContain("new changes aren’t saved until you do");
  expect(app.screen.getByRole("button", { name: "Reload app" })).toBeDefined();
});
