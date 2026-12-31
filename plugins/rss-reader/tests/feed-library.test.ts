import { registerAgentTools } from "../src/agent-tools";
import { expect, test } from "bun:test";
import type {
  PluginBookContent,
  PluginContext,
  PluginDisposable,
  PluginReactionEvent,
  PluginDocumentChange,
  PluginDocumentPageFilter,
  PluginToolDefinition,
} from "@read-aware/plugin-types";
import plugin from "../src/index";
import { parseFeed } from "../src/feed";
import {
  createSubscriptionFollower,
  ensureBook,
  forgetRemovedBook,
  loadFeedContent,
  openFeed,
  recoverFeedRemovals,
  refreshFeed,
  subscribe,
  unsubscribeFeed,
} from "../src/feed-library";
import { adoptSubscriptions, getFeed, loadFeeds, reclaimFeedContent, upsertFeed } from "../src/storage";
import type { RssPluginContext } from "../src/types";
import { importOpml } from "../src/opml-import";
import { feedDetailView, importOpmlView } from "../src/views";
import { refreshAllFeeds, REFRESH_SCHEDULE } from "../src/refresh";

const url = "https://example.com/feed";
const xml = (items: string) => `<rss><channel><title>Feed</title>${items}</channel></rss>`;
const item = (id: string, body = id) =>
  `<item><guid>${id}</guid><title>${id}</title><description>${body}</description></item>`;

function fixture() {
  const tools: PluginToolDefinition[] = [];
  const uriHandlers: import("@read-aware/plugin-types").PluginUriHandler[] = [];
  const tables = new Map<string, Map<string, unknown>>();
  const table = (name: string) => {
    let values = tables.get(name);
    if (!values) {
      values = new Map();
      tables.set(name, values);
    }
    return values;
  };
  const writes = new Map<string, number>();
  /** The book each document names (`options.bookId`). */
  const documentBooks = new Map<string, string | undefined>();
  /** Which books this device has, and which of them it knows the source of. */
  const shelf = new Set<string>();
  const bound = new Map<string, string>();
  const observers: { collection: string; notify: () => Promise<void> }[] = [];
  const revision = (name: string, id: string) =>
    table(name).has(id) ? `${writes.get(`${name}:${id}`) ?? 0}:${JSON.stringify(table(name).get(id))}` : null;
  const state = {
    xml: xml(item("one")),
    fetches: 0,
    notifications: 0,
    offline: false,
    failIndex: false,
    failNotify: false,
    failedUrls: new Set<string>(),
    bookId: "book-1",
    adds: 0,
    removes: 0,
    removalTargets: [] as (string | undefined)[],
    failFeedDelete: false,
    removeHold: undefined as Promise<void> | undefined,
    failRemove: false,
    historyPending: false,
    failCleanup: false,
    failRead: false,
    sourceRevision: "new",
    readingRevision: "old",
    readingBook: "book-1",
    events: [] as string[],
    hold: undefined as Promise<void> | undefined,
  };
  let removed:
    | ((event: import("@read-aware/plugin-types").PluginDomainEvent<"book.removed">) => Promise<void>)
    | undefined;
  let provider: ((key: string) => Promise<PluginBookContent>) | undefined;
  let scheduled: (() => void | Promise<void>) | undefined;
  const ctx = {
    locale: "en",
    lifecycle: { phase: "active" },
    withEvent: () => ({ ...ctx }),
    services: {
      storage: {
        get: () => null,
        observeDocuments: (query: { collection: string }, handler: (change: unknown) => Promise<void>) => {
          const observer = {
            collection: query.collection,
            notify: () => handler({ sequence: 1, status: "ready", result: {} }),
          };
          observers.push(observer);
          return { dispose: () => void observers.splice(observers.indexOf(observer), 1) };
        },
        applyDocuments: async (changes: PluginDocumentChange[]) => {
          for (let index = 0; index < changes.length; index++) {
            const change = changes[index]!;
            if (revision(change.collection, change.id) !== change.expectedRevision)
              return { status: "conflict", index };
          }
          if (changes.some((c) => c.collection === "feeds" && c.kind === "put") && state.failIndex)
            throw Object.assign(Error("Index write failed"), { code: "db/locked" });
          if (changes.some((c) => c.collection === "feeds" && c.kind === "delete") && state.failFeedDelete)
            throw Object.assign(Error("Feed deletion failed"), { code: "db/locked" });
          if (changes.some((c) => c.collection === "feed-content" && c.kind === "delete") && state.failCleanup)
            throw Object.assign(Error("Cleanup failed"), { code: "db/locked" });
          for (const change of changes) {
            if (change.kind === "put") {
              table(change.collection).set(change.id, structuredClone(change.data));
              documentBooks.set(`${change.collection}:${change.id}`, change.bookId);
            }
            if (change.kind === "delete") table(change.collection).delete(change.id);
            if (change.kind !== "check")
              writes.set(
                `${change.collection}:${change.id}`,
                (writes.get(`${change.collection}:${change.id}`) ?? 0) + 1,
              );
          }
          return {
            status: "applied",
            documents: changes
              .filter((c) => c.kind !== "check")
              .map((c) => ({ collection: c.collection, id: c.id, revision: revision(c.collection, c.id) })),
          };
        },
        collection: (name: string) => ({
          put: async (id: string, data: unknown, options?: { bookId?: string }) => {
            if (name === "feeds" && state.failIndex)
              throw Object.assign(Error("Index write failed"), { code: "db/locked" });
            table(name).set(id, structuredClone(data));
            documentBooks.set(`${name}:${id}`, options?.bookId);
            writes.set(`${name}:${id}`, (writes.get(`${name}:${id}`) ?? 0) + 1);
          },
          get: async (id: string) => {
            if (state.failRead) throw Error("Read failed");
            return table(name).has(id)
              ? {
                  id,
                  data: structuredClone(table(name).get(id)),
                  bookId: documentBooks.get(`${name}:${id}`),
                  revision: revision(name, id),
                  updatedAt: "",
                }
              : null;
          },
          delete: async (id: string) => {
            table(name).delete(id);
          },
          list: async () =>
            [...table(name)].map(([id, data]) => ({
              id,
              data: structuredClone(data),
              revision: revision(name, id),
              updatedAt: "",
            })),
          page: async ({ limit = 50, cursor }: { limit?: number; cursor?: string }) => {
            const rows = [...table(name)]
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([id, data]) => ({
                id,
                data: structuredClone(data),
                bookId: documentBooks.get(`${name}:${id}`),
                revision: revision(name, id),
                updatedAt: "",
              }));
            const signature = JSON.stringify(rows.map((r) => [r.id, r.revision]));
            const previous = cursor ? (JSON.parse(cursor) as { offset: number; signature: string }) : null;
            if (previous && previous.signature !== signature) return { status: "stale-cursor" };
            const offset = previous?.offset ?? 0;
            return {
              status: "ready",
              items: rows.slice(offset, offset + limit),
              nextCursor: offset + limit < rows.length ? JSON.stringify({ offset: offset + limit, signature }) : null,
            };
          },
        }),
      },
      network: {
        fetch: async (url: string) => {
          state.fetches++;
          if (state.hold) await state.hold;
          if (state.offline || state.failedUrls.has(url))
            throw Object.assign(Error("Offline"), { code: "plugin/network-timeout" });
          return new Response(state.xml);
        },
      },
      ui: { showToast: () => {}, liveView: async (render: () => unknown) => render() },
      schedules: {
        bind: (id: string, run: () => void | Promise<void>) => {
          expect(id).toBe(REFRESH_SCHEDULE);
          scheduled = run;
          return { dispose() {} };
        },
      },
    },
    domains: {
      library: {
        commands: {
          books: {
            addVirtualBook: async ({ key }: { key: string }) => {
              state.adds++;
              const has = bound.get(key);
              if (has && shelf.has(has)) return { id: has };
              shelf.add(state.bookId);
              bound.set(key, state.bookId);
              return { id: state.bookId };
            },
            bindVirtualBook: async ({ key, bookId }: { key: string; bookId: string }) => {
              const has = bound.get(key);
              if (has && shelf.has(has)) return { bookId: has };
              bound.delete(key);
              if (!shelf.has(bookId)) return { bookId: null };
              if (state.historyPending)
                throw Object.assign(new Error("Who made it is not known yet"), {
                  code: "library/book-history-pending",
                });
              bound.set(key, bookId);
              return { bookId };
            },
            removeVirtualBook: async (input: { key: string; expectedBookId?: string }) => {
              state.removes++;
              state.removalTargets.push(input.expectedBookId);
              if (state.removeHold) await state.removeHold;
              if (state.failRemove) throw Object.assign(new Error("Removal failed"), { code: "db/locked" });
              shelf.delete(bound.get(input.key) ?? "");
              bound.delete(input.key);
            },
            invalidateVirtualBook: async ({ key }: { key: string }) => {
              state.notifications++;
              const feed = await getFeed(ctx, key);
              expect(feed?.contentId).toBeDefined();
              expect(table("feed-content").has(feed!.contentId!)).toBe(true);
              if (state.failNotify) throw Object.assign(Error("Notification failed"), { code: "plugin/unavailable" });
              return { bookId: state.bookId, revision: "invalidated" };
            },
          },
        },
        queries: {
          books: {
            get: async (id: string) => (shelf.has(id) ? { id } : null),
            getContentState: async () => ({ sourceRevision: state.sourceRevision }),
          },
        },
        events: {
          subscribe: (_event: string, handler: typeof removed) => {
            removed = handler;
            return { dispose() {} };
          },
        },
      },
      reading: {
        queries: {
          session: async () => ({
            bookId: state.readingBook,
            status: "ready",
            sessionId: "session",
            sourceRevision: state.readingRevision,
            location: { bookId: state.readingBook, contentVersion: "current-version" },
          }),
        },
        commands: {
          reload: async (guard: unknown) => {
            expect(guard).toEqual({ bookId: state.bookId, sessionId: "session" });
            state.events.push("reload");
            state.readingRevision = state.sourceRevision;
          },
          openBook: async (bookId: string) => {
            state.events.push("open");
            state.readingBook = bookId;
          },
          goTo: async (target: { bookId: string; href: string; contentVersion: string }) => {
            expect(target.contentVersion).toBe("current-version");
            state.events.push(`go:${target.href}`);
          },
        },
      },
    },
    contributions: {
      uriHandlers: {
        register: (handler: import("@read-aware/plugin-types").PluginUriHandler) => {
          uriHandlers.push(handler);
          return { dispose() {} };
        },
      },
      contentProviders: {
        register: (value: { load: typeof provider }) => {
          provider = value.load;
          return { dispose() {} };
        },
      },
      headerActions: { register: () => ({ dispose() {} }) },
      commands: { register: () => ({ dispose() {} }) },
      agentTools: {
        register: (tool: PluginToolDefinition) => {
          tools.push(tool);
          return { dispose() {} };
        },
      },
    },
  } as unknown as RssPluginContext;
  return {
    ctx,
    state,
    table,
    shelf,
    bound,
    documentBooks,
    /** Subscriptions came in from another device. */
    synced: () => Promise.all(observers.filter((o) => o.collection === "subscriptions").map((o) => o.notify())),
    tools,
    uriHandlers,
    removed: (event: Parameters<NonNullable<typeof removed>>[0]) => removed!(event),
    provider: () => provider!,
    scheduled: () => scheduled!(),
  };
}

/** A subscription as it is on this device before it was ever fetched here with this version. */
function follow(f: ReturnType<typeof fixture>, feed: { url: string; title: string; bookId: string }) {
  f.table("subscriptions").set(feed.url, { url: feed.url, title: feed.title, addedAt: "2026-12-01T00:00:00.000Z" });
  f.documentBooks.set(`subscriptions:${feed.url}`, feed.bookId);
}

test("registered schedule rejects partial/all feed failures instead of reporting success", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  await subscribe(f.ctx, url);
  await subscribe(f.ctx, `${url}/second`);
  f.state.failedUrls.add(url);
  const start = f.state.fetches;
  expect(await refreshAllFeeds(f.ctx)).toContain("1");
  expect(f.state.fetches - start).toBe(2);
  await expect(Promise.resolve(f.scheduled())).rejects.toMatchObject({ code: "plugin/network-timeout" });
  expect(f.state.fetches - start).toBe(4);
  f.state.offline = true;
  await expect(Promise.resolve(f.scheduled())).rejects.toMatchObject({ code: "plugin/network-timeout" });
  f.state.offline = false;
  f.state.failedUrls.clear();
  await f.scheduled();
  expect(f.table("feeds").size).toBe(2);
});

test("scheduled refresh handles an empty collection and keeps four-request batching", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  await f.scheduled();
  expect(f.state.fetches).toBe(0);
  for (let index = 0; index < 9; index++) await subscribe(f.ctx, `${url}/${index}`);
  let release!: () => void;
  f.state.hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const start = f.state.fetches,
    running = f.scheduled();
  await Bun.sleep(0);
  expect(f.state.fetches - start).toBe(4);
  release();
  await running;
  expect(f.state.fetches - start).toBe(9);
});

const opml = (urls: string[]) =>
  `<opml><body>${urls.map((url) => `<outline xmlUrl="${url}"/>`).join("")}</body></opml>`;

test("OPML pages distinguish existing, added and failed entries and never refresh existing feeds", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  await subscribe(f.ctx, url);
  const urls = [url, ...Array.from({ length: 11 }, (_, index) => `${url}/${index}`)];
  f.state.failedUrls.add(urls[1]!);
  const input = opml(urls);
  const importer = f.tools.find((tool) => tool.name === "import_opml")!;
  expect(importer.approval).toBe("required");
  expect(importer.contexts).toEqual(["global"]);
  const page = await importer.execute({ opml: input });
  expect(page).toMatchObject({ total: 12, offset: 0, nextOffset: 10, added: 8, existing: 1, failed: 1 });
  expect((page as Awaited<ReturnType<typeof importOpml>>).items.map((item) => item.url)).toEqual(urls.slice(0, 10));
  expect(f.state.fetches).toBe(10);
  expect(await importOpml(f.ctx, input, 10)).toMatchObject({ nextOffset: null, added: 2, failed: 0 });
  const failed = (page as Awaited<ReturnType<typeof importOpml>>).items[1]!;
  expect(failed).toEqual({ url: urls[1]!, status: "failed", errorCode: "plugin/network-timeout" });
  const before = f.state.fetches;
  await expect(importOpml(f.ctx, input, -1)).rejects.toMatchObject({ code: "plugin/invalid-input" });
  await expect(importOpml(f.ctx, input, 0, 21)).rejects.toMatchObject({ code: "plugin/invalid-input" });
  await expect(importOpml(f.ctx, "<opml/>")).rejects.toMatchObject({ code: "plugin/invalid-input" });
  expect(f.state.fetches).toBe(before);
});

test("concurrent OPML imports create each subscription once and UI returns a paged outcome", async () => {
  const f = fixture(),
    input = opml([url]);
  const results = await Promise.all([importOpml(f.ctx, input), importOpml(f.ctx, input)]);
  expect(results.map((result) => result.added).sort((a, b) => a - b)).toEqual([0, 1]);
  expect(f.state.fetches).toBe(1);
  const view = importOpmlView(f.ctx, input);
  const form = view.blocks.find((block) => block.kind === "form")!;
  expect(form.fields[0]).toMatchObject({ value: input });
  expect(await form.onSubmit({ opml: "" })).toHaveProperty("fieldErrors.opml");
  const result = await form.onSubmit({ opml: input });
  expect(result).toMatchObject({ navigation: "replace", view: { kind: "detail", title: "Import subscriptions" } });
  expect(JSON.stringify(result)).toContain("already subscribed");
});

test("RSS unsubscribe tool requires approval, refuses changed bindings and preserves failed removals", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  const feed = await subscribe(f.ctx, url);
  const tool = f.tools.find((tool) => tool.name === "unsubscribe_feed")!;
  expect(tool.approval).toBe("required");
  expect(tool.contexts).toEqual(["global"]);
  await expect(tool.execute({ url, bookId: "old-book" })).rejects.toMatchObject({ code: "reader/superseded" });
  expect(await getFeed(f.ctx, url)).not.toBeNull();
  f.state.failRemove = true;
  await expect(tool.execute({ url, bookId: feed.bookId })).rejects.toMatchObject({ code: "db/locked" });
  expect(await getFeed(f.ctx, url)).not.toBeNull();
  f.state.failRemove = false;
  expect(await tool.execute({ url, bookId: feed.bookId })).toEqual({ unsubscribed: true, url, bookId: feed.bookId });
  expect(await getFeed(f.ctx, url)).toBeNull();
  expect(f.table("feed-content").size).toBe(0);
});

test("RSS IDs follow declared identities or links across insertion, reordering and edits", async () => {
  const before = await parseFeed(xml(item("one") + item("two")), url);
  const after = await parseFeed(xml(item("new") + item("two", "edited") + item("one") + item("one")), url);
  expect(after.articles).toHaveLength(3);
  expect(after.articles[1]!.id).toBe(before.articles[1]!.id);
  expect(after.articles[2]!.id).toBe(before.articles[0]!.id);
  expect(after.content.sections[1]!.html).toContain("edited");
  expect(before.articles[0]!.link).toBeUndefined();
  expect(before.content.sections[0]!.html).not.toContain("Read on the web");
  const atom = await parseFeed("<feed><entry><id>tag:stable</id><title>Before</title></entry></feed>", url);
  const atomEdit = await parseFeed("<feed><entry><id>tag:stable</id><title>After</title></entry></feed>", url);
  expect(atom.articles[0]!.id).toBe(atomEdit.articles[0]!.id);
  const linked = await parseFeed(xml("<item><link>/a</link><title>A</title></item>"), url);
  const linkedEdit = await parseFeed(xml("<item><link>/a</link><title>B</title></item>"), url);
  expect(linked.articles[0]!.id).toBe(linkedEdit.articles[0]!.id);
  const anonymous = await parseFeed(
    xml("<item><description>A</description></item><item><description>B</description></item>"),
    url,
  );
  expect(anonymous.articles[0]!.id).not.toBe(anonymous.articles[1]!.id);
});

test("activated provider opens saved full content offline, and unchanged refresh does not invalidate", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  const feed = await subscribe(f.ctx, url);
  expect(feed.contentId).toMatch(/^[a-f0-9]{64}$/);
  expect(feed.contentPending).toBeUndefined();
  expect(f.state.notifications).toBe(1);
  await subscribe(f.ctx, url);
  expect(f.state.notifications).toBe(1);
  f.state.offline = true;
  const content = await f.provider()(url);
  content.sections[0]!.html = "mutated";
  expect((await loadFeedContent(f.ctx, url)).sections[0]!.html).toBe("one");
  expect(f.state.fetches).toBe(2);
  expect(f.table("feed-content").size).toBe(1);
  expect(JSON.stringify(f.table("feeds").get(url))).not.toContain('"html"');
});

test("failed network/index writes preserve the old readable snapshot and pending notification retries", async () => {
  const f = fixture();
  const original = await subscribe(f.ctx, url);
  f.state.offline = true;
  await expect(subscribe(f.ctx, url)).rejects.toThrow("Offline");
  expect((await loadFeedContent(f.ctx, url)).sections[0]!.html).toBe("one");
  f.state.offline = false;
  f.state.xml = xml(item("one", "updated"));
  f.state.failIndex = true;
  await expect(subscribe(f.ctx, url)).rejects.toMatchObject({ code: "db/locked" });
  expect((await getFeed(f.ctx, url))?.contentId).toBe(original.contentId);
  expect(f.table("feed-content").size).toBe(1);
  f.state.failIndex = false;
  f.state.failNotify = true;
  await expect(subscribe(f.ctx, url)).rejects.toMatchObject({ code: "plugin/unavailable" });
  expect((await getFeed(f.ctx, url))?.contentPending).toBe(true);
  expect((await loadFeedContent(f.ctx, url)).sections[0]!.html).toBe("updated");
  f.state.failNotify = false;
  expect((await subscribe(f.ctx, url)).contentPending).toBeUndefined();
  expect(f.state.notifications).toBe(3);
  expect(f.table("feed-content").size).toBe(1);
  f.state.xml = "x".repeat(4 * 1024 * 1024 + 1);
  await expect(subscribe(f.ctx, url)).rejects.toMatchObject({ code: "plugin/payload-too-large" });
});

test("legacy source seeds once; a missing or corrupt referenced cache is an error, not a network fallback", async () => {
  const f = fixture();
  const old = { url, title: "Old", bookId: "book-1", articles: [{ id: "article-0", title: "Old" }] };
  f.table("feeds").set(url, old);
  follow(f, old);
  expect((await loadFeedContent(f.ctx, url)).sections[0]!.html).toBe("one");
  expect(f.state.fetches).toBe(1);
  expect(f.state.notifications).toBe(0);
  const feed = (await getFeed(f.ctx, url))!;
  f.table("feed-content").set(feed.contentId!, {
    version: 1,
    url,
    content: { sections: [{ id: feed.articles[0]!.id, html: "corrupt" }] },
  });
  await expect(loadFeedContent(f.ctx, url)).rejects.toMatchObject({ code: "library/content-unavailable" });
  f.table("feed-content").clear();
  await expect(loadFeedContent(f.ctx, url)).rejects.toMatchObject({ code: "library/content-unavailable" });
  expect(f.state.fetches).toBe(1);
});

test("same-feed operations serialize and removed-book cleanup cannot delete a resubscription", async () => {
  const f = fixture();
  let release!: () => void;
  f.state.hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = subscribe(f.ctx, url),
    second = subscribe(f.ctx, url);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(f.state.fetches).toBe(1);
  release();
  await Promise.all([first, second]);
  expect(f.state.fetches).toBe(2);
  expect(f.table("feed-content").size).toBe(1);
  await unsubscribeFeed(f.ctx, url);
  expect(await getFeed(f.ctx, url)).toBeNull();
  expect(f.table("feed-content").size).toBe(0);
  f.state.bookId = "book-2";
  await subscribe(f.ctx, url);
  expect(await forgetRemovedBook(f.ctx, "book-1")).toBeNull();
  expect((await getFeed(f.ctx, url))?.bookId).toBe("book-2");
});

test("explicit article open reloads an outdated current source before versioned navigation", async () => {
  const f = fixture();
  const feed = await subscribe(f.ctx, url);
  await openFeed(f.ctx, feed, feed.articles[0]!.id);
  expect(f.state.events).toEqual(["reload", "open", `go:${feed.articles[0]!.id}`]);
  f.state.events = [];
  await openFeed(f.ctx, feed);
  expect(f.state.events).toEqual(["open"]);
  await expect(openFeed(f.ctx, feed, "article-0")).rejects.toMatchObject({ code: "reader/target-not-found" });
  expect(f.state.fetches).toBe(1);
});

test("first use after reactivation reclaims paged orphans and keeps every published snapshot", async () => {
  const f = fixture();
  const feed = await subscribe(f.ctx, url);
  for (let index = 0; index < 205; index++)
    f.table("feed-content").set(`orphan-${index}`, { version: 1, url: `${url}/${index}`, content: {} });
  await plugin.activate({ ...f.ctx, lifecycle: { phase: "active" } });
  expect(f.table("feed-content").size).toBe(206); // Staging must not write.
  f.state.offline = true;
  expect((await f.provider()(url)).sections[0]!.html).toBe("one");
  expect([...f.table("feed-content").keys()]).toEqual([feed.contentId!]);
  expect(f.state.fetches).toBe(1);
});

test("failed cleanup remains discoverable and scheduled recovery retries even while offline", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  await subscribe(f.ctx, url);
  f.state.failCleanup = true;
  await unsubscribeFeed(f.ctx, url);
  expect(await getFeed(f.ctx, url)).toBeNull();
  expect(f.table("feed-content").size).toBe(1);
  await expect(Promise.resolve(f.scheduled())).rejects.toMatchObject({ code: "db/locked" });
  f.state.failCleanup = false;
  f.state.offline = true;
  await f.scheduled();
  expect(f.table("feed-content").size).toBe(0);
});

test("collector cannot delete a source published after its read or silently treat bad reads as absence", async () => {
  const f = fixture();
  const feed = await subscribe(f.ctx, url);
  f.table("feeds").delete(url);
  const apply = f.ctx.services.storage.applyDocuments;
  let once = true;
  f.ctx.services.storage.applyDocuments = async (changes) => {
    if (once && changes.some((c) => c.kind === "delete" && c.collection === "feed-content")) {
      once = false;
      await upsertFeed(f.ctx, feed);
    }
    return apply(changes);
  };
  await expect(reclaimFeedContent(f.ctx)).rejects.toMatchObject({ code: "plugin/storage-conflict" });
  expect(f.table("feed-content").has(feed.contentId!)).toBe(true);
  f.state.failRead = true;
  await expect(reclaimFeedContent(f.ctx)).rejects.toThrow("Read failed");
  expect(f.table("feed-content").size).toBe(1);
  f.state.failRead = false;
  f.table("feeds").set(url, { malformed: true });
  await expect(reclaimFeedContent(f.ctx)).rejects.toMatchObject({ code: "plugin/invalid-data" });
  expect(f.table("feed-content").size).toBe(1);
});

test("collector does not commit partial snapshots after cursor invalidation", async () => {
  const f = fixture();
  for (let index = 0; index < 101; index++) f.table("feed-content").set(`orphan-${index}`, { url: `${url}/${index}` });
  const collection = f.ctx.services.storage.collection;
  f.ctx.services.storage.collection = (name) => {
    const value = collection(name);
    return {
      ...value,
      page: async <T>(filter?: PluginDocumentPageFilter) => {
        const page = await value.page<T>(filter);
        if (!filter?.cursor) f.table("feed-content").set("new", { url });
        return page;
      },
    };
  };
  await expect(reclaimFeedContent(f.ctx)).rejects.toMatchObject({ code: "plugin/storage-conflict" });
  expect(f.table("feed-content").size).toBe(102);
});

test("a collector winning the publication race leaves no dangling reference and explicit retry republishes atomically", async () => {
  const f = fixture();
  const prior = await subscribe(f.ctx, url);
  f.table("feeds").delete(url);
  f.table("subscriptions").delete(url);
  const apply = f.ctx.services.storage.applyDocuments;
  let once = true;
  f.ctx.services.storage.applyDocuments = async (changes) => {
    if (once && changes.some((c) => c.kind === "put" && c.collection === "feed-content")) {
      once = false;
      await reclaimFeedContent(f.ctx);
    }
    return apply(changes);
  };
  await expect(subscribe(f.ctx, url)).rejects.toMatchObject({ code: "plugin/storage-conflict" });
  expect(await getFeed(f.ctx, url)).toBeNull();
  expect(f.table("feed-content").size).toBe(0);
  expect((await subscribe(f.ctx, url)).contentId).toBe(prior.contentId);
  f.state.offline = true;
  expect((await loadFeedContent(f.ctx, url)).sections[0]!.html).toBe("one");
});

test("durable unsubscribe survives host success plus document failure and never reopens or refreshes the removed book", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  const feed = await subscribe(f.ctx, url);
  const oldView = feedDetailView(f.ctx, feed),
    before = { adds: f.state.adds, fetches: f.state.fetches };
  f.state.failFeedDelete = true;
  await expect(unsubscribeFeed(f.ctx, url, feed.bookId)).rejects.toMatchObject({ code: "db/locked" });
  const pending = (await getFeed(f.ctx, url))!;
  expect(pending.removalId).toBeString();
  expect(f.state.removalTargets[0]).toBe(feed.bookId);
  expect(feedDetailView(f.ctx, pending).actions!.map((action) => action.id)).toEqual(["remove"]);
  const listed = await f.tools.find((tool) => tool.name === "list_feeds")!.execute({});
  expect(listed).toMatchObject([{ removalPending: true, bookId: feed.bookId }]);
  await expect(ensureBook(f.ctx, feed)).rejects.toMatchObject({ code: "plugin/storage-conflict" });
  await expect(loadFeedContent(f.ctx, url)).rejects.toMatchObject({ code: "plugin/storage-conflict" });
  await expect(refreshFeed(f.ctx, url)).rejects.toMatchObject({ code: "db/locked" });
  expect({ adds: f.state.adds, fetches: f.state.fetches }).toEqual(before);
  f.state.failFeedDelete = false;
  f.state.offline = true;
  // New activation object consumes the same persisted private documents.
  const restarted = { ...f.ctx };
  await refreshAllFeeds(restarted);
  expect(await getFeed(f.ctx, url)).toBeNull();
  expect(f.table("feed-content").size).toBe(0);
  await oldView.actions!.find((action) => action.id === "refresh")!.run();
  expect({ adds: f.state.adds, fetches: f.state.fetches }).toEqual(before);
});

test("the removal decision must persist before host deletion; late cleanup preserves a replacement subscription", async () => {
  const f = fixture();
  const feed = await subscribe(f.ctx, url);
  f.state.failIndex = true;
  await expect(unsubscribeFeed(f.ctx, url, feed.bookId)).rejects.toMatchObject({ code: "db/locked" });
  expect(f.state.removes).toBe(0);
  expect((await getFeed(f.ctx, url))!.removalId).toBeUndefined();
  f.state.failIndex = false;
  let release!: () => void;
  f.state.removeHold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const removal = unsubscribeFeed(f.ctx, url, feed.bookId);
  await Bun.sleep(0);
  expect(f.state.removes).toBe(1);
  const replacement = { ...feed, bookId: "replacement-book" };
  f.table("feeds").set(url, replacement);
  release();
  await expect(removal).rejects.toMatchObject({ code: "plugin/storage-conflict" });
  expect(await getFeed(f.ctx, url)).toEqual(replacement);
});

const pendingFeed = (target: string, index: number) => ({
  url: target,
  title: `Feed ${index}`,
  bookId: `book-${index}`,
  addedAt: "",
  lastFetched: "",
  articles: [],
});

test("every subscription loads past one page and past the old 1000-row window", async () => {
  const f = fixture();
  for (let index = 0; index < 1001; index++) follow(f, pendingFeed(`${url}/${index}`, index));
  const feeds = await loadFeeds(f.ctx);
  expect(feeds).toHaveLength(1001);
  expect(new Set(feeds.map((feed) => feed.url)).size).toBe(1001);
});

test("a write during the feed scan restarts it from the first page; a writer that never stops is a conflict", async () => {
  const f = fixture();
  for (let index = 0; index < 250; index++) follow(f, pendingFeed(`${url}/${index}`, index));
  const collection = f.ctx.services.storage.collection;
  let racing = 1;
  let late = 0;
  f.ctx.services.storage.collection = (name) => {
    const value = collection(name);
    return {
      ...value,
      page: async <T>(filter?: PluginDocumentPageFilter) => {
        const page = await value.page<T>(filter);
        // Another write lands after each first page while `racing` lasts.
        if (name === "subscriptions" && !filter?.cursor && racing > 0) {
          racing--;
          late++;
          follow(f, pendingFeed(`${url}/late-${late}`, 999));
        }
        return page;
      },
    };
  };
  const feeds = await loadFeeds(f.ctx);
  expect(feeds).toHaveLength(251); // the restarted scan sees the late write once, without duplicates
  expect(new Set(feeds.map((feed) => feed.url)).size).toBe(251);
  racing = Number.POSITIVE_INFINITY;
  await expect(loadFeeds(f.ctx)).rejects.toMatchObject({ code: "plugin/storage-conflict" });
});

test("pending removal recovery scans every page before mutation and retains ordinary subscriptions", async () => {
  const f = fixture();
  await subscribe(f.ctx, url);
  for (let index = 0; index < 205; index++) {
    const target = `${url}/pending-${index}`;
    f.table("feeds").set(target, {
      url: target,
      title: "Pending",
      bookId: `book-${index}`,
      addedAt: "",
      lastFetched: "",
      articles: [],
      removalId: `remove-${index}`,
    });
  }
  await recoverFeedRemovals(f.ctx);
  expect(f.state.removes).toBe(205);
  expect(f.table("feeds").size).toBe(1);
  expect(await getFeed(f.ctx, url)).not.toBeNull();
  const malformed = `${url}/malformed`;
  f.table("feeds").set(malformed, { url: malformed, title: "Invalid", bookId: "invalid", removalId: [] });
  await expect(getFeed(f.ctx, malformed)).rejects.toMatchObject({ code: "plugin/invalid-data" });
  await expect(recoverFeedRemovals(f.ctx)).rejects.toMatchObject({ code: "plugin/invalid-data" });
  expect(f.state.removes).toBe(205);
  expect(f.table("feeds").has(malformed)).toBe(true);
});

test("the storage query of the Agent awaits durable writes and propagate failures", async () => {
  const { ctx, tools } = fixture();
  const calls: string[] = [];
  const policy = {
    usage: {
      kv: { items: 1, valueBytes: 2 },
      documents: { items: 3, valueBytes: 4 },
      assets: { items: 0, valueBytes: 0 },
    },
    assets: { maxItems: 256, maxBytes: 536870912 },
    documents: { applyMaxDocumentBytes: 4194304, applyMaxBatchBytes: 8388608 },
  };
  ctx.services.storage.flush = async () => {
    calls.push("flush");
  };
  ctx.services.storage.policy = async () => {
    calls.push("policy");
    return policy as Awaited<ReturnType<typeof ctx.services.storage.policy>>;
  };
  registerAgentTools(ctx);
  const query = tools.find((tool) => tool.name === "storage_policy")!;
  expect(await query.execute({})).toEqual(policy);
  expect(calls).toEqual(["flush", "policy"]);
  ctx.services.storage.flush = async () => {
    throw Object.assign(Error("Write failed"), { code: "db/locked" });
  };
  calls.length = 0;
  await expect(query.execute({})).rejects.toMatchObject({ code: "db/locked" });
  expect(calls).toEqual([]);
});

test("RSS URI consumer only prefills a draft; invalid or extra inputs never subscribe", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  const handler = f.uriHandlers.find((item) => item.id === "subscribe")!;
  const result = await handler.open({ parameters: [{ key: "url", value: url }] });
  expect(result?.view).toMatchObject({ kind: "form", fields: [{ id: "url", value: url }] });
  expect(f.state.fetches).toBe(0);
  expect(f.state.adds).toBe(0);
  for (const parameters of [
    [],
    [{ key: "url", value: "file:///private" }],
    [
      { key: "url", value: url },
      { key: "url", value: url },
    ],
  ])
    expect(() => handler.open({ parameters })).toThrow();
});

test("removed-book reaction uses its bound context and shares serialization with a concurrent user refresh", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  await subscribe(f.ctx, url);
  let release!: () => void;
  f.state.hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const refresh = refreshFeed(f.ctx, url);
  await Bun.sleep(0);
  const reaction = { id: "host-event", status: "ready" as const };
  let bindings = 0,
    reactionWrites = 0;
  const originalWithEvent = f.ctx.withEvent;
  f.ctx.withEvent = ((event: PluginReactionEvent | undefined, registration?: PluginDisposable) => {
    if (registration) return originalWithEvent(event, registration);
    expect(event?.reaction).toBe(reaction);
    bindings++;
    return {
      ...f.ctx,
      services: {
        ...f.ctx.services,
        storage: {
          ...f.ctx.services.storage,
          applyDocuments: (changes: PluginDocumentChange[]) => {
            reactionWrites++;
            return f.ctx.services.storage.applyDocuments(changes);
          },
        },
      },
    };
  }) as PluginContext["withEvent"];
  const removal = f.removed({
    type: "book.removed",
    payload: { bookId: "book-1" },
    createdAt: "now",
    origin: "user",
    reaction,
  });
  await Bun.sleep(0);
  expect(bindings).toBe(1);
  expect(reactionWrites).toBe(0);
  release();
  await refresh;
  await removal;
  expect(reactionWrites).toBeGreaterThan(0);
  expect(await getFeed(f.ctx, url)).toBeNull();
});

test("a feed followed on another device opens here in the book that came with it", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  f.shelf.add("from-the-other-device");
  follow(f, { url, title: "Feed", bookId: "from-the-other-device" });
  const arrived = structuredClone(f.table("subscriptions").get(url));
  await f.synced();
  // Knowing the book's source is enough until it is read; nothing is fetched for it yet.
  expect(f.state.fetches).toBe(0);
  expect(await loadFeeds(f.ctx)).toEqual([
    {
      url,
      title: "Feed",
      bookId: "from-the-other-device",
      addedAt: "2026-12-01T00:00:00.000Z",
      lastFetched: "",
      articles: [],
    },
  ]);
  expect((await f.provider()(url)).sections[0]!.html).toBe("one");
  expect(await getFeed(f.ctx, url)).toMatchObject({ bookId: "from-the-other-device", articles: [{ title: "one" }] });
  expect([...f.shelf]).toEqual(["from-the-other-device"]);
  // Reading and refreshing here says nothing new to the other devices.
  await f.scheduled();
  expect(f.table("subscriptions").get(url)).toEqual(arrived);
});

test("a device still receiving its history makes no second book, and gives the synced one its source once it can", async () => {
  const f = fixture();
  f.state.historyPending = true;
  f.shelf.add("from-the-other-device");
  follow(f, { url, title: "Feed", bookId: "from-the-other-device" });
  const follower = createSubscriptionFollower(f.ctx, 1);
  await follower.follow(f.ctx);
  await expect(refreshFeed(f.ctx, url)).rejects.toMatchObject({ code: "library/book-history-pending" });
  expect(f.state.adds).toBe(0);
  expect(f.bound.size).toBe(0);

  f.state.historyPending = false;
  for (let i = 0; i < 200 && f.bound.size === 0; i++) await Bun.sleep(1);
  expect(f.bound.get(url)).toBe("from-the-other-device");
  expect(f.state.adds).toBe(0);
  follower.dispose();
});

test("a feed ended on another device leaves this one, cache and all, unless its own book is still here", async () => {
  const f = fixture();
  await plugin.activate(f.ctx);
  const gone = await subscribe(f.ctx, url);
  f.table("subscriptions").delete(url);
  f.shelf.delete(gone.bookId);
  await f.synced();
  expect(await loadFeeds(f.ctx)).toEqual([]);
  expect([f.table("feeds").size, f.table("feed-content").size]).toEqual([0, 0]);

  // Both devices had subscribed before they knew of each other; the other ended its own.
  f.state.bookId = "book-here";
  await subscribe(f.ctx, url);
  f.table("subscriptions").delete(url);
  f.state.offline = true;
  expect((await f.provider()(url)).sections[0]!.html).toBe("one");
  await f.synced();
  expect(await loadFeeds(f.ctx)).toMatchObject([{ url, bookId: "book-here" }]);
  expect(f.documentBooks.get(`subscriptions:${url}`)).toBe("book-here");
});

test("a refresh neither brings back a feed ended meanwhile nor puts back a book that went on another device", async () => {
  const f = fixture();
  const feed = await subscribe(f.ctx, url);
  let release!: () => void;
  f.state.hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const refresh = refreshFeed(f.ctx, url);
  await Bun.sleep(0);
  f.table("subscriptions").delete(url);
  release();
  await expect(refresh).rejects.toMatchObject({ code: "library/book-not-found" });
  expect(f.table("subscriptions").size).toBe(0);

  f.state.hold = undefined;
  follow(f, feed);
  f.shelf.delete(feed.bookId);
  const before = { adds: f.state.adds, fetches: f.state.fetches };
  expect(await refreshFeed(f.ctx, url)).toBeNull();
  expect({ adds: f.state.adds, fetches: f.state.fetches }).toEqual(before);
  // Opening the feed is the reader asking for it: it gets a book, and every device is told which.
  f.state.bookId = "book-new";
  expect((await ensureBook(f.ctx, feed)).bookId).toBe("book-new");
  expect(f.documentBooks.get(`subscriptions:${url}`)).toBe("book-new");
});

test("taking a second book for the same feed off the shelf keeps the subscription, with the other book", async () => {
  const f = fixture();
  await subscribe(f.ctx, url);
  f.shelf.add("book-elsewhere");
  follow(f, { url, title: "Feed", bookId: "book-elsewhere" });
  f.shelf.delete("book-1");
  expect(await forgetRemovedBook(f.ctx, "book-1")).toBeNull();
  expect(await loadFeeds(f.ctx)).toMatchObject([{ url, bookId: "book-elsewhere" }]);

  f.shelf.delete("book-elsewhere");
  expect(await forgetRemovedBook(f.ctx, "book-elsewhere")).toMatchObject({ url });
  expect(await loadFeeds(f.ctx)).toEqual([]);
});

test("a feed another device made known is unsubscribed here before it was ever opened, book included", async () => {
  const f = fixture();
  f.shelf.add("from-the-other-device");
  follow(f, { url, title: "Feed", bookId: "from-the-other-device" });
  await unsubscribeFeed(f.ctx, url, "from-the-other-device");
  expect(f.shelf.size).toBe(0);
  expect(await loadFeeds(f.ctx)).toEqual([]);
});

test("feeds from before subscriptions synced become subscriptions, in the order they were added", async () => {
  const f = fixture();
  const feed = (name: string, addedAt: string) => ({ ...pendingFeed(`${url}/${name}`, 1), addedAt });
  f.table("feeds").set(`${url}/late`, feed("late", "2026-12-02T00:00:00.000Z"));
  f.table("feeds").set(`${url}/early`, feed("early", "2026-12-01T00:00:00.000Z"));
  f.table("feeds").set(`${url}/ending`, { ...feed("ending", "2026-11-01T00:00:00.000Z"), removalId: "pending" });
  follow(f, { url: `${url}/known`, title: "Known elsewhere", bookId: "book-9" });
  f.table("feeds").set(`${url}/known`, feed("known", "2026-10-01T00:00:00.000Z"));
  await adoptSubscriptions(f.ctx);
  expect([...f.table("subscriptions").keys()]).toEqual([`${url}/known`, `${url}/early`, `${url}/late`]);
  expect(f.table("subscriptions").get(`${url}/known`)).toMatchObject({ title: "Known elsewhere" });
  expect(f.table("subscriptions").get(`${url}/late`)).toEqual({
    url: `${url}/late`,
    title: "Feed 1",
    addedAt: "2026-12-02T00:00:00.000Z",
  });
});
