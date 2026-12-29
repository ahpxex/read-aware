/**
 * Live sync status + backlog for the progress surfaces (header indicator,
 * Data & Sync panel). The snapshot is the scheduler's; the backlog ("what
 * still owes the relay a push") is a store count, polled only while a
 * consumer is actually looking at it.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { invoke } from "@/platform/ipc";
import { isTauri } from "@/platform/environment";
import { createLogger } from "@/platform/logger";
import { getSyncStatusSnapshot, subscribeSyncStatus } from "@/platform/sync/sync-scheduler";
import { syncMoving } from "../lib/sync-progress";

const log = createLogger("sync");

export function useSyncStatus() {
  return useSyncExternalStore(subscribeSyncStatus, getSyncStatusSnapshot);
}

export type SyncBacklog = { events: number; blobs: number };

/**
 * A backlog read while its consumer looks: the last value the store gave, or
 * why it could not. A failed read drops the value it replaces, so stale counts
 * never stand in for the ones that could not be read, and nothing read never
 * passes for nothing waiting.
 */
export type BacklogRead<T> = { value: T | null; error: unknown };

const BACKLOG_POLL_MS = 2_000;

const UNREAD: BacklogRead<never> = { value: null, error: null };

/**
 * One store backlog while `active` (a popover open, the settings panel
 * mounted). Polls at a human pace during a running cycle so the numbers drain
 * live; otherwise refreshes once per activation and after each cycle completes.
 *
 * A read never lands over a later one: a slow poll answered after the next
 * would put back counts the outbox no longer has. A consumer that looks away drops
 * what it read, so looking again never shows the last look's counts as now.
 */
function useStoreBacklog<T>(active: boolean, command: string, what: string): BacklogRead<T> {
  const status = useSyncStatus();
  const [read, setRead] = useState<BacklogRead<T>>(UNREAD);
  const syncing = syncMoving(status);

  useEffect(() => {
    if (!active || !isTauri()) {
      setRead(UNREAD);
      return;
    }
    let cancelled = false;
    let issued = 0;
    let landed = 0;
    const load = async () => {
      const request = ++issued;
      // A read lands unless a later one already did; polls slower than their
      // interval still show the newest answer to arrive.
      const current = () => {
        if (cancelled || request < landed) return false;
        landed = request;
        return true;
      };
      try {
        const value = await invoke<T>(command);
        if (current()) setRead({ value, error: null });
      } catch (error) {
        log.warn(`${what} failed`, error);
        if (current()) setRead({ value: null, error });
      }
    };
    void load();
    if (!syncing)
      return () => {
        cancelled = true;
      };
    const timer = window.setInterval(() => void load(), BACKLOG_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
    // lastSyncAt: one refresh after a cycle lands, so idle numbers are final.
  }, [active, syncing, status.lastSyncAt, command, what]);

  return read;
}

/** Outbox counts (`sync_outbox_counts`) while `active`. */
export function useSyncBacklog(active: boolean): BacklogRead<SyncBacklog> {
  return useStoreBacklog<SyncBacklog>(active, "sync_outbox_counts", "Outbox count");
}

/** One book the relay doesn't hold yet, from `sync_book_backlog` (sync.rs). */
export type SyncBookBacklogRow = {
  bookId: string;
  title: string;
  byteSize: number | null;
  /** `unverified`: the relay may already hold it — the verify phase decides. */
  pushState: "pending" | "failed" | "rejected" | "unverified";
  lastError: string | null;
  /** false = a manifest-only ghost: some OTHER device owes this upload. */
  localBytes: boolean;
};

/** Per-book upload backlog (`sync_book_backlog`) for the Data & Sync panel, while `active`. */
export function useSyncBookBacklog(active: boolean): BacklogRead<SyncBookBacklogRow[]> {
  return useStoreBacklog<SyncBookBacklogRow[]>(active, "sync_book_backlog", "Book backlog");
}
