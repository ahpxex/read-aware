import { AppError } from "@read-aware/core";
import { isTauri } from "../platform/environment";
import { createLogger } from "../platform/logger";
import { verifyProjectionReport } from "../platform/projection-verification";
import { ProjectionRepairController } from "./projection-repair-controller";
import { projectionVerificationSummary } from "./projection-summary";

const log = createLogger("diagnostics-service");

export const projectionRepair = new ProjectionRepairController(
  async (origin) => {
    if (!isTauri()) throw new AppError("ui/unavailable", "Checking the library requires the desktop app");
    return projectionVerificationSummary(await verifyProjectionReport(origin));
  },
  async () => (await import("../features/settings/lib/projection-repair-apply")).applyProjectionRepair(),
  (error) => log.error("Projection repair failed", error),
);
