/**
 * The reader's book search over a plugin's virtual book as the desktop app
 * runs it: `useContentsSearch` with the library domain's text search, the
 * book's content built from the plugin's content provider, and the plugin
 * announcing that its source changed (`invalidateVirtualBook`). Only the
 * native store is answered (`library_get_book`, the book's stored text state
 * and the local settings writes), and the engine is its content queries, as
 * the app finds them once the engine has loaded (there is no renderer here).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { EngineAPI } from "@foliate/engine-api";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { flushLocalKV, localKV } from "@/platform/local-store";
import { bindVirtualBook } from "@/features/plugins/lib/virtual-books";
import { buildPluginContext } from "@/features/plugins/runtime/plugin-context";
import { bookSearchSession, useContentsSearch } from "./useContentsSearch";

const REGISTRY_KEY = "read-aware-virtual-books";
const NO_TITLES: readonly string[] = [];

let app: AppDom;
let savedRegistry: string | null;
let restoreEngine: () => void;

/** The engine's content queries and the DOM they parse with, as the loaded engine has them. */
async function installContentEngine(window: AppDom["window"]): Promise<() => void> {
  const navigation = await import("@foliate/content-navigation");
  const scope = globalThis as { __readawareFoliate?: EngineAPI };
  const globals: Record<string, unknown> = {
    DOMParser: window.DOMParser,
    NodeFilter: window.NodeFilter,
    Range: window.Range,
    XMLSerializer: window.XMLSerializer,
    __readawareFoliate: {
      contentCFI: navigation.contentCFI,
      searchContentSection: navigation.searchContentSection,
      resolveTextQuote: navigation.resolveTextQuote,
    } as Partial<EngineAPI>,
  };
  const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(scope, key)] as const);
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(scope, key, { configurable: true, writable: true, value });
  return () => {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(scope, key, descriptor);
      else Reflect.deleteProperty(scope, key);
    }
  };
}

beforeEach(async () => {
  app = await installAppDom();
  // The virtual book registry is written through local settings.
  app.native.answer("set_kv", null).answer("delete_kv", null);
  // A promoted plugin recovers its durable jobs; this feed has none.
  app.native.answer("durable_job_list", []);
  // No text of the book is stored yet, so the search reads every section.
  app.native.answer("book_text_state", null);
  restoreEngine = await installContentEngine(app.window);
  savedRegistry = localKV.getItem(REGISTRY_KEY);
  bookSearchSession.clear();
});
afterEach(async () => {
  bookSearchSession.clear();
  if (savedRegistry === null) localKV.removeItem(REGISTRY_KEY);
  else localKV.setItem(REGISTRY_KEY, savedRegistry);
  await flushLocalKV();
  restoreEngine();
  await app.cleanup();
});

/** The text hits of a search, one row per hit, labelled with where the search stands. */
function SearchHarness({ bookId, query }: { bookId: string; query: string }) {
  const { text } = useContentsSearch(bookId, query, true, NO_TITLES);
  if (text.status === "idle") return null;
  if (text.status === "error") return <p>error</p>;
  return (
    <section aria-label={text.status}>
      {text.hits.map((hit) => (
        <p key={hit.id}>{`${hit.excerpt.pre}${hit.excerpt.match}${hit.excerpt.post}`.trim()}</p>
      ))}
    </section>
  );
}

/** The search panel closes, and opens again on the same query. */
async function reopen(bookId: string, query: string) {
  await app.render(null);
  await app.render(<SearchHarness bookId={bookId} query={query} />);
}

/** A feed plugin whose single source is the virtual book `bookId`. */
async function feedBook(bookId: string, html: string) {
  const record = libraryBookRow(bookId, { title: "Feed", format: "virtual", fileLocal: false });
  // The shelf reads the library again when a book's content changes.
  app.native.answer("library_get_book", record).answer("library_load", [record]);
  const plugin = buildPluginContext(
    {
      id: "search-feed",
      name: "Feed",
      version: "1",
      schemaVersion: 1,
      requires: {},
      permissions: ["library:write"],
    },
    "0.5.4",
    [],
  );
  plugin.lifecycle.promote();
  let content = { title: "Feed", sections: [{ id: "today", html }] };
  plugin.context.contributions.contentProviders.register({ id: "feed", load: async () => content });
  bindVirtualBook(bookId, { pluginId: "search-feed", providerId: "feed", key: "source" });
  await flushLocalKV();
  return {
    /** The feed's source changes, and the plugin says so. */
    async publish(next: string) {
      content = { title: "Feed", sections: [{ id: "today", html: next }] };
      await plugin.context.domains.library!.commands!.books.invalidateVirtualBook({
        providerId: "feed",
        key: "source",
      });
    },
    stop: () => plugin.lifecycle.stop(),
  };
}

test("a search reopened after the book's source changed finds the new text, not what the old text held", async () => {
  const bookId = `feed-${crypto.randomUUID()}`;
  const feed = await feedBook(bookId, "<p>Spice harvest on the Arrakis plain.</p>");
  try {
    await app.render(<SearchHarness bookId={bookId} query="Arrakis" />);
    await eventually(() => app.screen.getByRole("region", { name: "done" }));
    app.screen.getByText("Spice harvest on the Arrakis plain.");

    await feed.publish("<p>Storm over Arrakis tonight.</p>");
    await reopen(bookId, "Arrakis");

    await eventually(() => app.screen.getByText("Storm over Arrakis tonight."));
    expect(app.screen.queryByText("Spice harvest on the Arrakis plain.")).toBeNull();
  } finally {
    feed.stop();
  }
});

test("a search reopened while the source is unchanged answers from memory without reading the book again", async () => {
  const bookId = `feed-${crypto.randomUUID()}`;
  const feed = await feedBook(bookId, "<p>Spice harvest on the Arrakis plain.</p>");
  try {
    await app.render(<SearchHarness bookId={bookId} query="Arrakis" />);
    await eventually(() => app.screen.getByRole("region", { name: "done" }));
    const reads = app.native.callsTo("library_get_book").length;

    await reopen(bookId, "Arrakis");
    // Recalled at once, before a search could have settled, and the book is not read.
    app.screen.getByRole("region", { name: "done" });
    app.screen.getByText("Spice harvest on the Arrakis plain.");
    expect(app.native.callsTo("library_get_book")).toHaveLength(reads);
  } finally {
    feed.stop();
  }
});
