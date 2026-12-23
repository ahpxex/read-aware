/**
 * The reader's own book covers (docs/features/book-metadata.md, 封面).
 *
 * A chosen image and its `book.coverChosen` event are written by one native
 * command, in one transaction: the bytes never cross IPC (the native side
 * reads the picked file) and can never exist without the event or the other
 * way round. The events it committed are broadcast here, as an import's are.
 */
import type { HlcStamp } from "@read-aware/core";
import { actorOrigin, type DomainActor } from "../platform/domain-actor";
import { runDomainWrite } from "../platform/domain-write-gate";
import { inAggregateWriteOrder } from "../platform/aggregate-write-order";
import { broadcastDomainEventDrafts, observeCommittedStamps, type DomainEventDraft } from "../platform/domain-events";
import { isTauri } from "../platform/environment";
import { invoke } from "../platform/ipc";
import { announceBooksChanged } from "./library-announcements";
import type { ResourceOwner } from "../services/resource-owner";

/** A file the native picker returned: a path (or Android content URI) and its name. */
export type PickedImage = { path: string; name?: string };

type CoverChange = { events: { type: DomainEventDraft["type"]; hlc: HlcStamp; payload: unknown }[] };

function assertDesktop(what: string) {
  if (!isTauri()) throw new Error(`${what} is desktop-only — the browser build is a UI shell without storage.`);
}

function announce(change: CoverChange, origin?: DomainActor): void {
  observeCommittedStamps(change.events.map((event) => event.hlc));
  broadcastDomainEventDrafts(
    change.events.map((event) => ({ type: event.type, payload: event.payload, origin }) as DomainEventDraft),
  );
}

/** Make the picked image the book's cover. Fails with `library/invalid-cover` when it is no usable image. */
export function chooseBookCover(bookId: string, image: PickedImage, origin?: DomainActor): Promise<void> {
  assertDesktop("Choosing a cover");
  return inAggregateWriteOrder("book", [bookId], () =>
    runDomainWrite(async () => {
      const change = await invoke<CoverChange>("library_choose_cover", {
        bookId,
        path: image.path,
        origin: origin === undefined ? null : actorOrigin(origin),
      });
      announce(change, origin);
    }),
  );
}

/**
 * Make one of an actor's sealed image resources the book's cover (Library
 * 1.38, the plugin form of `chooseBookCover`). The owner checks that the
 * resource is the actor's own and keeps it alive through the native write,
 * which reads the snapshot itself: the bytes never cross IPC.
 */
export function chooseBookCoverResource(
  owner: ResourceOwner,
  bookId: string,
  resourceId: string,
  origin: DomainActor,
  signal?: AbortSignal,
): Promise<void> {
  assertDesktop("Choosing a cover");
  return owner.useForWrite(
    resourceId,
    (resource, beforeWrite) =>
      runDomainWrite(async () => {
        beforeWrite();
        const change = await invoke<CoverChange>("library_choose_cover_resource", {
          bookId,
          resourceId: resource.id,
          origin: actorOrigin(origin),
        });
        announce(change, origin);
        announceBooksChanged([bookId], origin);
      }),
    signal,
  );
}

/** Go back to the automatic cover: the file's, else a metadata provider's. */
export function resetBookCover(bookId: string, origin?: DomainActor): Promise<void> {
  assertDesktop("Resetting a cover");
  // After a cover chosen just before it, not racing it to the store.
  return inAggregateWriteOrder("book", [bookId], () =>
    runDomainWrite(async () => {
      const change = await invoke<CoverChange>("library_reset_cover", {
        bookId,
        origin: origin === undefined ? null : actorOrigin(origin),
      });
      announce(change, origin);
    }),
  );
}

/**
 * Record what a metadata provider found for the book's cover: the image's
 * bytes, or null when it found none (clearing its earlier cover). The
 * native side keeps only a plausible raster cover (`library/invalid-cover`
 * otherwise) and writes nothing when the provider's cover is unchanged.
 */
export function recordProvidedCover(
  bookId: string,
  providerId: string,
  bytes: Uint8Array | null,
  origin: DomainActor,
): Promise<void> {
  assertDesktop("Recording a provided cover");
  return runDomainWrite(async () => {
    const change = await invoke<CoverChange>("library_provide_cover", bytes ?? new Uint8Array(0), {
      headers: { "x-book-id": bookId, "x-provider-id": providerId },
    });
    announce(change, origin);
  });
}
