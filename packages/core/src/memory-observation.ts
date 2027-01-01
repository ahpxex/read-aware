import type { BookGraphQuery, BookGraphResult } from "./book-memory";
import type { MemorySnapshot } from "./memory-management";
import type { MemoryQuery, MemoryRecord } from "./memory-query";
import type { UserProfilePage, UserProfileQuery } from "./user-profile";
import type { MemoryPage, MemoryPageQuery } from "./memory-page";

/** Query filters do not expand the actor's memory grant or spoiler boundary. */
export type MemoryObservationQuery =
  | { kind: "profile"; query?: UserProfileQuery }
  | { kind: "search"; query: MemoryQuery }
  | { kind: "page"; query: MemoryPageQuery }
  | { kind: "inspect"; memoryId: string }
  | { kind: "bookGraph"; bookId: string; query?: BookGraphQuery };
export type MemoryObservationResult =
  | { kind: "profile"; profile: UserProfilePage }
  | { kind: "search"; memories: MemoryRecord[] }
  | { kind: "page"; page: MemoryPage }
  | { kind: "inspect"; snapshot: MemorySnapshot | null }
  | { kind: "bookGraph"; graph: BookGraphResult };
/** Revision orders this subscription only; it is not a mutation/CAS token. */
export type MemoryObservation = { revision: number } & (
  | { status: "ready"; result: MemoryObservationResult }
  | { status: "error"; errorCode: string }
);
