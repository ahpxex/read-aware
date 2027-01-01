import { causalActor, type DomainActor } from "../platform/domain-actor";
import { AppError, type ProjectionVerification } from "@read-aware/core";

type State =
  | null
  | { step: "checking" }
  | { step: "preview"; report: ProjectionVerification }
  | { step: "working" }
  | { step: "done" }
  | { step: "failed"; error: unknown };

/** Lives outside the settings page: a confirmed repair finishes, and its
 * prompt to reload stays, whatever page the reader goes to meanwhile. */
export class ProjectionRepairController {
  private state: State = null;
  private generation = 0;
  private listeners = new Set<() => void>();
  constructor(
    private verify: (origin: DomainActor) => Promise<ProjectionVerification>,
    private apply: () => Promise<void>,
    private log: (error: unknown) => void,
  ) {}
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private publish(state: State) {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
  open = async () => {
    if (this.state) throw new AppError("ui/unavailable", "Projection repair controls are already active");
    const ticket = ++this.generation;
    this.publish({ step: "checking" });
    try {
      const report = await this.verify(causalActor("user"));
      if (ticket === this.generation) this.publish({ step: "preview", report });
    } catch (error) {
      this.log(error);
      if (ticket === this.generation) this.publish({ step: "failed", error });
    }
  };
  close = () => {
    // Leaving after confirmation cannot hide the repair or the reload it needs.
    if (this.state?.step === "working" || this.state?.step === "done") return;
    this.generation++;
    this.publish(null);
  };
  confirm = async () => {
    if (this.state?.step !== "preview" || this.state.report.consistent) return;
    this.publish({ step: "working" });
    try {
      await this.apply();
      this.publish({ step: "done" });
    } catch (error) {
      this.log(error);
      this.publish({ step: "failed", error });
    }
  };
}
