/**
 * Agent adapter for the shared, read-only chapter graph projection.
 * The reading boundary is applied here; the pure read model never grants spoilers.
 */
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { AppError, type BookGraphQuery } from "@read-aware/core";
import { MAX_GRAPH_NAMES, normalizeBookGraphQuery, queryBookGraph, type BookGraphBoundary } from "../memory/book-graph";
import { chapterMemoryPolicy } from "../memory/book-memory-policy";
import type { RuntimeDeps } from "../ports";
import type { ThreadScope } from "../thread-scope";
import { resolveBookId } from "./current-book";
import { spoilersAllowed } from "./spoiler-access";
import { textResult } from "./tool-result";
import type { AgentTurnState } from "./turn-state";
import { arr, int, obj, opt, str } from "@earendil-works/pi-schema";

export function buildGraphTools(scope: ThreadScope, deps: RuntimeDeps, turnState?: AgentTurnState): AgentTool[] {
  return [
    {
      name: "query_book_graph",
      label: "Query book graph",
      description:
        "Query this edition's distilled chapter memory: characters or concepts, aliases, relationships and zero-based provenance chapter indices. In replies use original chapter titles from get_toc, not these raw indices. FIRST STOP for identity/relationship questions. This graph is a summary, not source text; verify quotations with read_chapter/search_book_text at the provenance chapter. Pass names for profiles, chapterIndex for one chapter, or neither for an overview. bookId defaults to the current book. Missing or withheld digests are not proof that an entity does not occur in the book; the app adds the chapters the reader has read by itself, as they read and talk about the book.",
      parameters: obj({
        names: opt(
          arr(str({ minLength: 1, maxLength: 256 }), {
            minItems: 1,
            maxItems: MAX_GRAPH_NAMES,
            description: `At most ${MAX_GRAPH_NAMES} names per call; ask about a longer list in several calls`,
          }),
        ),
        chapterIndex: opt(int({ minimum: 0 })),
        bookId: opt(str()),
      }),
      execute: async (_id, params) => {
        const raw = params as BookGraphQuery & { bookId?: string };
        const query = normalizeBookGraphQuery({
          ...(raw.names !== undefined ? { names: raw.names } : {}),
          ...(raw.chapterIndex !== undefined ? { chapterIndex: raw.chapterIndex } : {}),
        });
        const target = resolveBookId(scope, raw.bookId);
        const ownBook = scope.kind === "book" && target === scope.bookId;
        // A metadata failure cannot disable the fence. Do not catch it as a missing classification.
        const book = await deps.library.getBook(target);
        if (!book) throw new AppError("reader/book-not-found", "Book not found");
        let boundary: BookGraphBoundary = { kind: "all" };
        if (ownBook && !spoilersAllowed(scope, turnState, target)) {
          const sampled = turnState?.bookMemoryBoundary;
          const chapterIndex = sampled
            ? sampled.kind === "before"
              ? sampled.chapterIndex
              : undefined
            : (turnState?.spoilerFence?.readerChapterIndex ?? turnState?.spoilerFence?.throughChapterIndex);
          // A turn sampled as all-visible cannot override a later restrictive classification.
          boundary = chapterMemoryPolicy(book, chapterIndex).boundary;
        }
        // A book asked about in a global conversation gets its missing chapters after the
        // reply, as a book's own conversation does for its book.
        if (!ownBook) turnState?.graphBooks.add(target);
        const digests = await deps.bookMemory.listDigests(target);
        const result = queryBookGraph(digests, query, boundary, book.narrativity);
        return textResult(result);
      },
    },
  ];
}
