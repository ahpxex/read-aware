import { causalActor, stampEventCause, type DomainActor } from "../platform/domain-actor";
import { observeSnapshot } from "../domain/snapshot-observation";
import {
  AppError,
  type ReaderPanel,
  type ReaderPanelReceipt,
  type ReaderPanelsSnapshot,
  type ReaderPanelsView,
  type ReaderPluginPanelReceipt,
  type ReadingSessionGuard,
} from "@read-aware/core";
import type { ReadingSessionController } from "../domain/reading-session-controller";
import { readingRuntime } from "../domain/reading-runtime";
import { watchReaderSession } from "../domain/reader-session-watch";
import { createLogger } from "../platform/logger";
import { PendingIntentSlot } from "../platform/pending-intent";
import { assertReaderPanelWidth, type ResizableReaderPanel } from "@read-aware/core";

type Adapter = {
  apply(panel: ReaderPanel, open: boolean, signal: AbortSignal, origin: DomainActor): Promise<void>;
  /** Show a plugin's panel in the chat's place, or put it away. */
  applyPlugin(id: string, open: boolean, signal: AbortSignal, origin: DomainActor): Promise<void>;
  applyWidth(panel: ResizableReaderPanel, width: number, signal: AbortSignal, origin: DomainActor): Promise<void>;
  requestCommit(token: number, origin: DomainActor): void;
};
type Binding = {
  sessionId: string;
  bookId: string;
  adapter: Adapter;
  view: ReaderPanelsView;
  release(origin?: DomainActor): void;
};
type Operation =
  | { kind: "panel"; panel: ReaderPanel; open: boolean }
  | { kind: "plugin"; id: string; open: boolean }
  | { kind: "width"; panel: ResizableReaderPanel; width: number };
type Receipt = ReaderPanelReceipt | ReaderPluginPanelReceipt;
type Request = Operation & {
  binding: Binding;
  /** The adapter applied it and asked for the matching commit. */
  ready: boolean;
  origin: DomainActor;
};
const panels: readonly ReaderPanel[] = ["toc", "annotations", "appearance", "chat"];

/** Whether the committed view is what the operation asked for. */
function fulfilled(operation: Operation, view: ReaderPanelsView): boolean {
  if (operation.kind === "width") return view.sizes[operation.panel] === operation.width;
  if (operation.kind === "plugin") {
    const shown = view.pluginPanel?.id === operation.id ? view.pluginPanel : null;
    return operation.open ? shown?.visible === true : shown === null;
  }
  const state = view.panels[operation.panel];
  return state.open === operation.open && (!operation.open || state.visible);
}

/** S3 presentation service. The reading domain retains session and chrome ownership. */
export class ReaderPanelsService {
  private binding?: Binding;
  private readonly pending: PendingIntentSlot<Request, Receipt>;
  private revision = 0;
  private origin: DomainActor = causalActor("system");
  private observers = new Set<(source: object) => void>();

  constructor(
    private readonly reading: Pick<ReadingSessionController, "snapshot" | "observe" | "setControls">,
    private readonly report: (error: unknown) => void,
    deadlineMs = 10_000,
  ) {
    this.pending = new PendingIntentSlot({
      deadlineMs,
      timeout: () => new AppError("reader/timeout", "Reader panel did not commit"),
      superseded: () => new AppError("reader/superseded", "A newer panel intent replaced this request"),
    });
  }

  snapshot(): ReaderPanelsSnapshot | null {
    const binding = this.binding;
    const current = this.reading.snapshot();
    if (!binding || current.status !== "ready" || current.sessionId !== binding.sessionId) return null;
    return stampEventCause(
      {
        ...structuredClone(binding.view),
        sessionId: binding.sessionId,
        bookId: binding.bookId,
        revision: this.revision,
      },
      this.origin,
    );
  }

  observe(handler: (state: ReaderPanelsSnapshot | null, source: object) => unknown, origin?: DomainActor): () => void {
    if (typeof handler !== "function") throw new AppError("reader/invalid-target", "Expected panel observer");
    if (this.observers.size >= 64) throw new AppError("ui/observer-limit", "Too many panel observers");
    return observeSnapshot(
      () => this.snapshot(),
      (notify) => {
        this.observers.add(notify);
        return () => {
          this.observers.delete(notify);
        };
      },
      handler,
      this.report,
      origin,
    );
  }

  bind(
    sessionId: string,
    bookId: string,
    adapter: Adapter,
    initial: ReaderPanelsView,
    origin: DomainActor = "system",
  ): {
    publish(view: ReaderPanelsView, token: number, origin?: DomainActor): void;
    dispose(origin?: DomainActor): void;
  } {
    this.checkGuard({ sessionId, bookId });
    origin = causalActor(origin);
    this.binding?.release(origin);
    const binding: Binding = { sessionId, bookId, adapter, view: structuredClone(initial), release: () => {} };
    this.binding = binding;
    const dispose = (origin: DomainActor = this.origin) => {
      if (this.binding !== binding) return;
      this.binding = undefined;
      this.cancel(new AppError("reader/superseded", "Reader panels session ended"));
      unobserve();
      this.changed(origin);
    };
    // The initial guard already proved identity.
    const unobserve = watchReaderSession(this.reading, { sessionId, bookId }, dispose);
    binding.release = dispose;
    this.changed(origin);
    return {
      dispose,
      publish: (view, token, origin = "system") => {
        if (this.binding !== binding) return;
        const hidden = binding.view.controlsVisible && !view.controlsVisible;
        const changed = JSON.stringify(binding.view) !== JSON.stringify(view);
        binding.view = structuredClone(view);
        if (hidden) this.cancel(new AppError("reader/superseded", "Reader controls were hidden"));
        const intent = this.pending.current;
        const request = intent?.payload;
        if (intent && request?.binding === binding && request.ready && intent.token === token) {
          if (fulfilled(request, view)) {
            const snapshot = stampEventCause(
              {
                ...structuredClone(view),
                sessionId,
                bookId,
                revision: this.revision + (changed ? 1 : 0),
              },
              request.origin,
            );
            // Settle with this commit before an observer can start another operation.
            this.pending.confirm(
              intent,
              request.kind === "plugin"
                ? { status: "completed", pluginPanel: request.id, snapshot }
                : { status: "completed", panel: request.panel, snapshot },
            );
          } else this.cancel(new AppError("reader/superseded", "Reader panel state changed before completion"));
        }
        if (changed) this.changed(origin);
      },
    };
  }

  /**
   * `bookId`'s panels, once they are attached. Panels belong to a ready
   * reader, and a reading-mode switch re-opens the book's engine inside the
   * same reading session: until the new engine attaches, the reader is
   * loading and the panels are detached. A change the reader asks for in that
   * moment, such as closing the appearance popover right after picking
   * Scroll, waits here instead of failing. So does one asked for right after the
   * book opened: a reader is ready a moment before its panels are. Resolves at
   * once when the panels are attached, and `null` when the reader is not opening this book, the
   * session is replaced or fails, or `signal` aborts.
   */
  whenAttached(bookId: string, signal?: AbortSignal): Promise<ReaderPanelsSnapshot | null> {
    const attached = this.snapshot();
    if (attached) return Promise.resolve(attached.bookId === bookId ? attached : null);
    const { sessionId } = this.reading.snapshot();
    const reopening = () => {
      const current = this.reading.snapshot();
      return (
        current.sessionId === sessionId &&
        current.bookId === bookId &&
        (current.status === "loading" || current.status === "ready")
      );
    };
    if (!sessionId || !reopening() || signal?.aborted) return Promise.resolve(null);
    return new Promise((resolve) => {
      let done = false;
      const stops: (() => void)[] = [];
      const finish = (value: ReaderPanelsSnapshot | null) => {
        if (done) return;
        done = true;
        for (const stop of stops) stop();
        resolve(value);
      };
      const check = () => {
        const next = this.snapshot();
        if (next) finish(next.bookId === bookId ? next : null);
        else if (!reopening()) finish(null);
      };
      const onAbort = () => finish(null);
      signal?.addEventListener("abort", onAbort, { once: true });
      stops.push(() => signal?.removeEventListener("abort", onAbort));
      // Panels attach after the reader turns ready, so both changes are watched.
      this.observers.add(check);
      stops.push(() => this.observers.delete(check));
      const stopReading = this.reading.observe(check);
      if (done) stopReading();
      else stops.push(stopReading);
    });
  }

  setPanel(
    panel: ReaderPanel,
    open: boolean,
    signal?: AbortSignal,
    guard?: ReadingSessionGuard,
    origin: DomainActor = "user",
  ): Promise<ReaderPanelReceipt> {
    if (!panels.includes(panel) || typeof open !== "boolean")
      return Promise.reject(new AppError("reader/invalid-target", "Invalid reader panel operation"));
    return this.dispatch({ kind: "panel", panel, open }, signal, guard, origin) as Promise<ReaderPanelReceipt>;
  }

  /** `id` is a header action's key; the reader shows it only while its plugin offers that panel. */
  setPluginPanel(
    id: string,
    open: boolean,
    signal?: AbortSignal,
    guard?: ReadingSessionGuard,
    origin: DomainActor = "user",
  ): Promise<ReaderPluginPanelReceipt> {
    if (typeof id !== "string" || !id || typeof open !== "boolean")
      return Promise.reject(new AppError("reader/invalid-target", "Invalid plugin panel operation"));
    return this.dispatch({ kind: "plugin", id, open }, signal, guard, origin) as Promise<ReaderPluginPanelReceipt>;
  }

  setWidth(
    panel: ResizableReaderPanel,
    width: number,
    signal?: AbortSignal,
    guard?: ReadingSessionGuard,
    origin: DomainActor = "user",
  ): Promise<ReaderPanelReceipt> {
    try {
      assertReaderPanelWidth(panel, width);
    } catch (error) {
      return Promise.reject(error);
    }
    return this.dispatch({ kind: "width", panel, width }, signal, guard, origin) as Promise<ReaderPanelReceipt>;
  }

  private dispatch(
    operation: Operation,
    signal?: AbortSignal,
    guard?: ReadingSessionGuard,
    origin: DomainActor = "user",
  ): Promise<Receipt> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    try {
      this.checkGuard(guard);
    } catch (error) {
      return Promise.reject(error);
    }
    const binding = this.binding;
    if (!binding || !this.snapshot())
      return Promise.reject(new AppError("reader/unavailable", "Reader panels are not attached"));
    origin = causalActor(origin);
    const request: Request = { ...operation, binding, origin, ready: false };
    const { intent, settled } = this.pending.begin(request, signal);
    void (async () => {
      const { signal: live } = intent;
      if (operation.kind !== "width" && operation.open)
        await this.reading.setControls(true, live, { sessionId: binding.sessionId, bookId: binding.bookId }, origin);
      live.throwIfAborted();
      if (operation.kind === "width") await binding.adapter.applyWidth(operation.panel, operation.width, live, origin);
      else if (operation.kind === "plugin")
        await binding.adapter.applyPlugin(operation.id, operation.open, live, origin);
      else await binding.adapter.apply(operation.panel, operation.open, live, origin);
      live.throwIfAborted();
      if (!this.pending.holds(intent) || this.binding !== binding) return;
      request.ready = true;
      binding.adapter.requestCommit(intent.token, origin);
    })().catch((error) => {
      if (this.pending.holds(intent)) this.cancel(error);
    });
    return settled;
  }

  private checkGuard(guard?: ReadingSessionGuard): void {
    const current = this.reading.snapshot();
    if (
      guard !== undefined &&
      (!guard ||
        typeof guard !== "object" ||
        (guard.sessionId !== undefined && typeof guard.sessionId !== "string") ||
        (guard.bookId !== undefined && typeof guard.bookId !== "string"))
    )
      throw new AppError("reader/invalid-target", "Invalid session guard");
    if (
      (guard?.sessionId !== undefined && guard.sessionId !== current.sessionId) ||
      (guard?.bookId !== undefined && guard.bookId !== current.bookId)
    )
      throw new AppError("reader/superseded", "Reader panels target changed");
    if (!current.sessionId || current.status !== "ready")
      throw new AppError("reader/unavailable", "Reader panels require a ready reader");
  }
  private cancel(error: unknown): void {
    this.pending.cancel(error);
  }
  private changed(origin: DomainActor): void {
    this.origin = causalActor(origin);
    const source = stampEventCause({}, this.origin),
      revision = ++this.revision;
    for (const handler of [...this.observers]) {
      if (revision !== this.revision) break;
      handler(source);
    }
  }
}

const log = createLogger("reader-panels");
export const readerPanels = new ReaderPanelsService(readingRuntime, (error) =>
  log.warn("Panel observer failed", error),
);
