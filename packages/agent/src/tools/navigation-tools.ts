import type { AgentTool } from "@earendil-works/pi-agent-core";
import { normalizeBookNavigationTargetsQuery, type BookNavigationTargetsQuery } from "@read-aware/core";
import type { RuntimeDeps } from "../ports";
import type { ThreadScope } from "../thread-scope";
import { requireShelfBooks, resolveBookId } from "./current-book";
import { readingFence } from "./spoiler-access";
import { textResult } from "./tool-result";
import type { AgentTurnState } from "./turn-state";
import { bool, int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";

export function buildNavigationTools(scope: ThreadScope, deps: RuntimeDeps, state?: AgentTurnState): AgentTool[] {
  return [
    {
      name: "list_book_navigation_targets",
      label: "Book navigation targets",
      description:
        "List up to 20 versioned source sections (kind=sections) or book-provided page labels (kind=pages). Get contentVersion from get_toc(view=navigation) first; continue with nextOffset. Source index is zero-based reading order, not TOC ordinal or extracted chapter number. Sections include non-linear notes; PDF/comics use one source section per page. Pages are only an existing page-list, never invented printed numbers or screen page counts. Optional label matches the exact source page label, preserving duplicates; an available empty result means no match, absent means no page-list. Null location is not navigable. Copy a returned location to open_book. Reads navigation metadata only, not passage text, and does not grant spoiler access.",
      parameters: obj({
        bookId: opt(str()),
        contentVersion: str({ minLength: 1, maxLength: 256 }),
        kind: oneOf(["sections", "pages"]),
        offset: opt(int({ minimum: 0 })),
        label: opt(str({ minLength: 1, maxLength: 300 })),
      }),
      execute: async (_id, params, signal) => {
        signal?.throwIfAborted();
        const input = params as Omit<BookNavigationTargetsQuery, "bookId"> & { bookId?: string };
        const query = normalizeBookNavigationTargetsQuery({
          ...input,
          bookId: resolveBookId(scope, input.bookId),
          limit: 20,
        });
        await requireShelfBooks(scope, deps, query.bookId);
        const result = await deps.bookText.listNavigationTargets(query, signal);
        signal?.throwIfAborted();
        return textResult(result);
      },
    },
    {
      name: "find_book_locations",
      label: "Find book locations",
      description:
        "Find exact text matches and return versioned locations suitable for open_book. Unlike search_book_text this does not use token fallback. Pagination is bounded by matches and scanned sections; follow nextCursor to continue, including when a batch has no hits. Narrative searches stay behind the reading fence unless the reader explicitly grants spoilers.",
      parameters: obj({
        bookId: opt(str()),
        query: str({ minLength: 1, maxLength: 500 }),
        matchCase: opt(bool()),
        wholeWords: opt(bool()),
        cursor: opt(str()),
        contentVersion: opt(str()),
      }),
      execute: async (_id, params, signal) => {
        const raw = params as {
          bookId?: string;
          query: string;
          matchCase?: boolean;
          wholeWords?: boolean;
          cursor?: string;
          contentVersion?: string;
        };
        const bookId = resolveBookId(scope, raw.bookId);
        await requireShelfBooks(scope, deps, bookId);
        const fence = readingFence(scope, state, bookId);
        const result = await deps.bookText.searchLocations(
          {
            bookId,
            query: raw.query,
            matchCase: raw.matchCase,
            wholeWords: raw.wholeWords,
            cursor: raw.cursor,
            contentVersion: raw.contentVersion,
            limit: 12,
            ...(fence ? { throughChapterIndex: fence.throughChapterIndex } : {}),
          },
          signal,
        );
        return textResult(result);
      },
    },
  ];
}
