import { causalActor, stampEventCause, type DomainActor } from "../platform/domain-actor";
import { observeSnapshot } from "../domain/snapshot-observation";
import { AppError, type ReaderImageSnapshot, type ReaderImageTransform } from "@read-aware/core";
import type { ReadingSessionController } from "../domain/reading-session-controller";
import { readingRuntime } from "../domain/reading-runtime";
import { watchReaderSession } from "../domain/reader-session-watch";
import { createLogger } from "../platform/logger";

type Identity = { id: string; bookId: string; sessionId: string };
/** `close` puts the viewer away when its reading session ends. */
type Adapter = { close(origin: DomainActor): void };
type Binding = {
  identity: Identity;
  view: ReaderImageTransform;
  dispose(origin?: DomainActor): void;
};
const superseded = () => new AppError("reader/superseded", "The image viewer's reading session ended");

/** What the open lightbox shows; the viewer itself owns zoom, pan and closing. */
export class ReaderImageService {
  private binding?: Binding;
  private revision = 0;
  private origin: DomainActor = causalActor("system");
  private listeners = new Set<(source: object) => void>();
  constructor(
    private reading: Pick<ReadingSessionController, "snapshot" | "observe">,
    private report: (error: unknown) => void,
  ) {}

  snapshot(): ReaderImageSnapshot | null {
    const b = this.binding,
      session = this.reading.snapshot();
    if (
      !b ||
      session.status !== "ready" ||
      session.sessionId !== b.identity.sessionId ||
      session.bookId !== b.identity.bookId
    )
      return null;
    return stampEventCause({ ...b.identity, ...b.view, revision: this.revision }, this.origin);
  }
  observe(handler: (value: ReaderImageSnapshot | null, source: object) => unknown, origin?: DomainActor): () => void {
    if (typeof handler !== "function") throw new AppError("reader/invalid-target", "Expected image observer");
    if (this.listeners.size >= 64) throw new AppError("ui/observer-limit", "Too many image observers");
    return observeSnapshot(
      () => this.snapshot(),
      (notify) => {
        this.listeners.add(notify);
        return () => {
          this.listeners.delete(notify);
        };
      },
      handler,
      this.report,
      origin,
    );
  }
  private changed(origin: DomainActor) {
    this.origin = causalActor(origin);
    const source = stampEventCause({}, this.origin),
      revision = ++this.revision;
    for (const listener of [...this.listeners]) {
      if (this.revision !== revision) break;
      listener(source);
    }
  }
  bind(identity: Identity, adapter: Adapter, initial: ReaderImageTransform, origin: DomainActor = "user") {
    const session = this.reading.snapshot();
    if (session.status !== "ready" || session.sessionId !== identity.sessionId || session.bookId !== identity.bookId)
      throw superseded();
    origin = causalActor(origin);
    this.binding?.dispose(origin);
    const binding: Binding = { identity: { ...identity }, view: { ...initial }, dispose: () => {} };
    this.binding = binding;
    let unobserve = () => {};
    const dispose = (origin?: DomainActor) => {
      if (this.binding !== binding) return;
      this.binding = undefined;
      unobserve();
      this.changed(causalActor(origin ?? this.origin));
    };
    binding.dispose = dispose;
    unobserve = watchReaderSession(
      this.reading,
      { sessionId: identity.sessionId, bookId: identity.bookId },
      (origin) => {
        dispose(origin);
        adapter.close(origin);
      },
    );
    if (this.binding === binding) this.changed(origin);
    return {
      dispose,
      publish: (view: ReaderImageTransform, origin: DomainActor = "user") => {
        if (this.binding !== binding) return;
        const changed = JSON.stringify(view) !== JSON.stringify(binding.view);
        binding.view = { ...view };
        if (changed) this.changed(causalActor(origin));
      },
    };
  }
}
const log = createLogger("reader-image");
export const readerImage = new ReaderImageService(readingRuntime, (error) => log.warn("Image observer failed", error));
