/**
 * The books of this visit to the sync page: those waiting to go up, and those
 * that went up while the reader was looking, which stay in sight until they
 * leave the page.
 */
import { useState } from "react";
import type { SyncBookBacklogRow } from "@/features/sync";
import { EMPTY_SHELF, nextShelf, type UploadShelf } from "../lib/sync-overview";

export function useUploadShelf(rows: SyncBookBacklogRow[] | null): UploadShelf {
  const [read, setRead] = useState<SyncBookBacklogRow[] | null>(null);
  const [shelf, setShelf] = useState<UploadShelf>(EMPTY_SHELF);
  if (rows === null || rows === read) return shelf;
  const next = nextShelf(shelf, rows);
  setRead(rows);
  setShelf(next);
  return next;
}
