import { AppError } from "./errors";

export type MemoryScope = "user" | "global" | `book:${string}`;
export type MemoryKind = "fact" | "preference" | "insight" | "summary";
export type MemoryStatus = "active" | "superseded" | "forgotten";
export interface MemoryRecord {
  id: string;
  scope: MemoryScope;
  kind: MemoryKind;
  content: string;
  /** 0..1 significance; evidenceCount records reinforcement independently. */
  importance: number;
  evidenceCount: number;
  pinned?: boolean;
  /** Legacy omission means active; superseded/forgotten records are excluded from retrieval. */
  status?: MemoryStatus;
  createdAt: string;
  updatedAt: string;
}
/** Unicode White_Space, the set Rust's `char::is_whitespace` uses. */
const MEMORY_WHITESPACE = /[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/u;
/** The text two memories must share to be the same memory: whitespace runs collapsed to one
 * space, trimmed and lowercased. Mirrors `canonical_memory_content` in crates/store, which keys
 * native admission and content lookup. */
export function canonicalMemoryContent(content: string): string {
  return content.split(MEMORY_WHITESPACE).filter(Boolean).join(" ").toLowerCase();
}
/** A native page holds at most 1 MiB; a row over 128 KiB fails explicitly. Any number of
 * matching rows can be paged. A query selects explicit scopes; permission to read memory is
 * separately granted by the host. */
export type MemoryQuery = { scopes: MemoryScope[]; query?: string; limit?: number };
export function normalizeMemoryQuery(input: MemoryQuery): MemoryQuery {
  const fail = (): never => {
    throw new AppError("memory/invalid-query", "Expected explicit memory scopes and a bounded query");
  };
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => !["scopes", "query", "limit"].includes(key))
  )
    return fail();
  if (
    !Array.isArray(input.scopes) ||
    !input.scopes.length ||
    input.scopes.length > 16 ||
    input.scopes.some(
      (scope) =>
        typeof scope !== "string" ||
        (scope !== "user" &&
          scope !== "global" &&
          (!scope.startsWith("book:") || !scope.slice(5).trim() || scope.length > 261)),
    )
  )
    return fail();
  if (input.query !== undefined && (typeof input.query !== "string" || input.query.length > 2000)) return fail();
  if (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 100))
    return fail();
  return {
    scopes: [...new Set(input.scopes)],
    ...(input.query !== undefined ? { query: input.query.trim() } : {}),
    limit: input.limit ?? 20,
  };
}
