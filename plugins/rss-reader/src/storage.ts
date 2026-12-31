/**
 * A subscription is two documents, both keyed by the feed's URL. What the
 * reader chose, that they follow this feed, is in "subscriptions" and goes
 * with them to every device. What this device fetched and still has to do is
 * in "feeds" and stays here: the articles, when they were last read, the
 * cached content they belong to, a removal not yet finished. A device that has
 * only heard of a subscription has no "feeds" document until it first fetches.
 *
 * Schema 1 kept everything in "feeds", and earlier versions a single KV array
 * under the same name; the schema migration brings both up before activation.
 */
import type { PluginDocumentChange, PluginMigrationStorage } from "@read-aware/plugin-types";
import type { FeedArticle, FeedSubscription } from "./types";
import { CONTENT_COLLECTION, type CachedFeedContent } from "./content-cache";

const COLLECTION = "feeds";
/** Synced (`syncedCollections`); its document's `bookId` is the feed's virtual book. */
export const SUBSCRIPTIONS = "subscriptions";

type Subscription = { url: string; title: string; addedAt: string };

type StorageCtx = {
  services: { storage: PluginMigrationStorage };
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readArticle(value: unknown): FeedArticle | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.title !== "string") {
    return null;
  }
  return {
    id: value.id,
    title: value.title,
    link: typeof value.link === "string" ? value.link : undefined,
    publishedAt: typeof value.publishedAt === "string" ? value.publishedAt : undefined,
    publishedAtIso: typeof value.publishedAtIso === "string" ? value.publishedAtIso : undefined,
  };
}

export function readFeed(value: unknown): FeedSubscription | null {
  if (
    !isRecord(value) ||
    typeof value.url !== "string" ||
    typeof value.title !== "string" ||
    typeof value.bookId !== "string" ||
    (value.removalId !== undefined &&
      (typeof value.removalId !== "string" || !value.removalId || value.removalId.length > 80))
  ) {
    return null;
  }
  const articles = Array.isArray(value.articles)
    ? value.articles.map(readArticle).filter((article): article is FeedArticle => article !== null)
    : [];

  return {
    url: value.url,
    title: value.title,
    bookId: value.bookId,
    addedAt: typeof value.addedAt === "string" ? value.addedAt : "",
    lastFetched: typeof value.lastFetched === "string" ? value.lastFetched : "",
    articles,
    ...(typeof value.contentId === "string" ? { contentId: value.contentId } : {}),
    ...(value.contentPending === true ? { contentPending: true } : {}),
    ...(typeof value.removalId === "string" ? { removalId: value.removalId } : {}),
  };
}

const FEED_PAGE = 200;
/** Whole-scan restarts tolerated before a racing writer is reported as a conflict. */
const FEED_SCAN_ATTEMPTS = 3;

type FeedRow = { id: string; data: unknown; bookId?: string; revision: string };

/**
 * A collection to its end, newest write first. Paged: a single bounded `list`
 * used to cap this at 1000, so refresh, the feed list, the Agent tool and
 * book-removal cleanup silently missed the rest. A write during the scan
 * expires the cursor; the scan restarts from the first page rather than
 * combining two snapshots.
 */
async function scan(ctx: StorageCtx, collection: string): Promise<FeedRow[]> {
  for (let attempt = 0; attempt < FEED_SCAN_ATTEMPTS; attempt++) {
    const rows: FeedRow[] = [];
    let cursor: string | undefined;
    let stale = false;
    do {
      const page = await ctx.services.storage.collection(collection).page<unknown>({ limit: FEED_PAGE, cursor });
      if (page.status === "stale-cursor") {
        stale = true;
        break;
      }
      rows.push(...page.items);
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    if (!stale) return rows;
  }
  throw conflict();
}

/** Another version of the plugin may have written this one, on another device. */
function readSubscription(value: unknown, url: string): Subscription | null {
  if (!isRecord(value) || value.url !== url || typeof value.title !== "string") return null;
  return { url, title: value.title, addedAt: typeof value.addedAt === "string" ? value.addedAt : "" };
}

/** The feed as this device knows it; without anything of its own yet, what the subscription says. */
function joined(subscription: Subscription, bookId: string | undefined, local: FeedSubscription | null) {
  if (local) return { ...local, addedAt: subscription.addedAt || local.addedAt };
  return { ...subscription, bookId: bookId ?? "", lastFetched: "", articles: [] };
}

/**
 * Every feed the reader follows, latest subscription first, and after them the
 * ones whose removal this device has still to finish.
 */
export async function loadFeeds(ctx: StorageCtx): Promise<FeedSubscription[]> {
  const subscriptions = await scan(ctx, SUBSCRIPTIONS);
  const local = new Map<string, FeedSubscription>();
  for (const row of await scan(ctx, COLLECTION)) {
    const feed = readFeed(row.data);
    if (feed) local.set(feed.url, feed);
  }
  const feeds: FeedSubscription[] = [];
  for (const row of subscriptions) {
    const subscription = readSubscription(row.data, row.id);
    if (!subscription) continue;
    feeds.push(joined(subscription, row.bookId, local.get(row.id) ?? null));
    local.delete(row.id);
  }
  return [...feeds, ...[...local.values()].filter((feed) => feed.removalId)];
}

const invalid = () => Object.assign(new Error("Invalid RSS subscription"), { code: "plugin/invalid-data" });

async function readBoth(ctx: StorageCtx, url: string) {
  const subscribed = await ctx.services.storage.collection(SUBSCRIPTIONS).get<unknown>(url);
  const kept = await ctx.services.storage.collection(COLLECTION).get<unknown>(url);
  const subscription = subscribed ? readSubscription(subscribed.data, url) : null;
  const local = kept ? readFeed(kept.data) : null;
  if ((subscribed && !subscription) || (kept && !local)) throw invalid();
  return { subscribed, subscription, kept, local };
}

/** The feed at `url`, if the reader follows it or its removal is not finished. */
export async function getFeed(ctx: StorageCtx, url: string): Promise<FeedSubscription | null> {
  const { subscribed, subscription, local } = await readBoth(ctx, url);
  if (subscription) return joined(subscription, subscribed?.bookId, local);
  return local?.removalId ? local : null;
}

/** What this device has of a feed, followed or not: a book still on the shelf keeps opening from it. */
export async function getLocalFeed(ctx: StorageCtx, url: string): Promise<FeedSubscription | null> {
  return (await readBoth(ctx, url)).local;
}

const conflict = () =>
  Object.assign(new Error("RSS storage changed; retry the operation"), { code: "plugin/storage-conflict" });
/**
 * Saves what this device has of a feed. `subscribe` also records that the
 * reader follows it, with this book, for every device; without it a
 * subscription that has gone meanwhile, perhaps ended on another device, is
 * not brought back.
 */
export async function upsertFeed(
  ctx: StorageCtx,
  feed: FeedSubscription,
  content?: CachedFeedContent,
  { subscribe = false }: { subscribe?: boolean } = {},
): Promise<void> {
  const subscribed = await ctx.services.storage.collection(SUBSCRIPTIONS).get(feed.url);
  const kept = await ctx.services.storage.collection(COLLECTION).get(feed.url);
  if (!subscribed && !subscribe)
    throw Object.assign(new Error("RSS subscription was removed"), { code: "reader/superseded" });
  const changes: PluginDocumentChange[] = [
    subscribe
      ? {
          kind: "put",
          collection: SUBSCRIPTIONS,
          id: feed.url,
          expectedRevision: subscribed?.revision ?? null,
          data: { url: feed.url, title: feed.title, addedAt: feed.addedAt } satisfies Subscription,
          bookId: feed.bookId || undefined,
        }
      : { kind: "check", collection: SUBSCRIPTIONS, id: feed.url, expectedRevision: subscribed!.revision },
    {
      kind: "put",
      collection: COLLECTION,
      id: feed.url,
      expectedRevision: kept?.revision ?? null,
      data: feed,
      bookId: feed.bookId || undefined,
    },
  ];
  // Cache and its published reference share one private-document transaction.
  // Re-publication after a collector ran must recreate/check the cache too.
  if (feed.contentId) {
    const cached = await ctx.services.storage.collection(CONTENT_COLLECTION).get(feed.contentId);
    if (!content && !cached)
      throw Object.assign(new Error("Referenced RSS cache is missing"), { code: "library/content-unavailable" });
    changes.push(
      content
        ? {
            kind: "put",
            collection: CONTENT_COLLECTION,
            id: feed.contentId,
            expectedRevision: cached?.revision ?? null,
            data: content,
            bookId: feed.bookId || undefined,
          }
        : { kind: "check", collection: CONTENT_COLLECTION, id: feed.contentId, expectedRevision: cached!.revision },
    );
  }
  const result = await ctx.services.storage.applyDocuments(changes);
  if (result.status !== "applied") throw conflict();
}

/** Ends the subscription on every device and forgets what this one has of it. */
export async function removeFeed(
  ctx: StorageCtx,
  url: string,
  expected?: { bookId: string; removalId?: string },
): Promise<void> {
  const { subscribed, subscription, kept, local } = await readBoth(ctx, url);
  const feed = subscription ? joined(subscription, subscribed?.bookId, local) : local;
  if (!feed) return;
  if (expected && (feed.bookId !== expected.bookId || feed.removalId !== expected.removalId)) throw conflict();
  await deleteFeedDocuments(ctx, [
    ...(subscribed ? [{ collection: SUBSCRIPTIONS, id: url, revision: subscribed.revision }] : []),
    ...(kept ? [{ collection: COLLECTION, id: url, revision: kept.revision }] : []),
  ]);
  if (feed.contentId) await discardUnreferencedContent(ctx, feed.contentId);
}

/** Forgets what this device has of a feed, whoever follows it. */
export async function forgetLocalFeed(ctx: StorageCtx, url: string): Promise<void> {
  const { kept, local } = await readBoth(ctx, url);
  if (!kept) return;
  await deleteFeedDocuments(ctx, [{ collection: COLLECTION, id: url, revision: kept.revision }]);
  if (local?.contentId) await discardUnreferencedContent(ctx, local.contentId);
}

async function deleteFeedDocuments(
  ctx: StorageCtx,
  documents: { collection: string; id: string; revision: string }[],
): Promise<void> {
  const result = await ctx.services.storage.applyDocuments(
    documents.map(({ collection, id, revision }) => ({ kind: "delete", collection, id, expectedRevision: revision })),
  );
  if (result.status !== "applied") throw conflict();
}

/** The book a subscription names for every device; a feed this device has its own book for may differ. */
export async function subscribedBook(ctx: StorageCtx, url: string): Promise<string | null> {
  return (await ctx.services.storage.collection(SUBSCRIPTIONS).get(url))?.bookId ?? null;
}

/** What this device has of feeds the reader does not follow: ended elsewhere, or never made known. */
export async function unfollowedFeeds(ctx: StorageCtx): Promise<FeedSubscription[]> {
  const followed = new Set((await scan(ctx, SUBSCRIPTIONS)).map((row) => row.id));
  return (await scan(ctx, COLLECTION)).flatMap((row) => {
    const feed = readFeed(row.data);
    return feed && !feed.removalId && !followed.has(row.id) ? [feed] : [];
  });
}

/**
 * One-time adoption of the pre-0.7 KV array. Documents win on collision (a
 * partially migrated install must not regress), and the KV key is removed
 * only after every entry landed.
 */
export async function migrateLegacyFeeds(ctx: StorageCtx): Promise<void> {
  const legacy = ctx.services.storage.get<unknown>("feeds");
  if (!Array.isArray(legacy)) return;
  for (const raw of legacy) {
    const feed = readFeed(raw);
    if (!feed) continue;
    const existing = await ctx.services.storage.collection(COLLECTION).get(feed.url);
    if (!existing) await ctx.services.storage.collection(COLLECTION).put(feed.url, feed, { bookId: feed.bookId });
  }
  await ctx.services.storage.remove("feeds");
}

/** Schema 2: the feeds this device had become subscriptions every device has. */
export async function adoptSubscriptions(ctx: StorageCtx): Promise<void> {
  const subscriptions = ctx.services.storage.collection(SUBSCRIPTIONS);
  // Oldest first, so that the latest stays the first of the list.
  for (const feed of (await unfollowedFeeds(ctx)).sort((a, b) => a.addedAt.localeCompare(b.addedAt)))
    await subscriptions.put(
      feed.url,
      { url: feed.url, title: feed.title, addedAt: feed.addedAt } satisfies Subscription,
      {
        bookId: feed.bookId,
      },
    );
}

/** Conditional collection cleanup never deletes a currently published source. */
async function discardIfUnreferenced(ctx: StorageCtx, id: string, expectedRevision?: string): Promise<boolean> {
  const cached = await ctx.services.storage.collection(CONTENT_COLLECTION).get<{ url?: unknown }>(id);
  if (!cached || (expectedRevision && cached.revision !== expectedRevision)) return false;
  const url = cached.data?.url;
  if (typeof url !== "string" || !url)
    throw Object.assign(new Error("Invalid RSS cache owner"), { code: "plugin/invalid-data" });
  const document = await ctx.services.storage.collection(COLLECTION).get(url);
  const feed = document ? readFeed(document.data) : null;
  if (document && (!feed || feed.url !== url))
    throw Object.assign(new Error("Invalid RSS subscription"), { code: "plugin/invalid-data" });
  if (feed?.contentId === id) return false;
  const result = await ctx.services.storage.applyDocuments([
    { kind: "check", collection: COLLECTION, id: url, expectedRevision: document?.revision ?? null },
    { kind: "delete", collection: CONTENT_COLLECTION, id, expectedRevision: cached.revision },
  ]);
  if (result.status !== "applied") throw conflict();
  return true;
}

export async function discardUnreferencedContent(ctx: StorageCtx, id: string): Promise<void> {
  try {
    await discardIfUnreferenced(ctx, id);
  } catch (error) {
    console.warn("RSS unreferenced content cleanup deferred", error);
  }
}

/** Scan without writes so pagination remains valid; retain only identities,
 * never the article bodies. Failures leave rows discoverable on the next run. */
export async function reclaimFeedContent(ctx: StorageCtx): Promise<{ scanned: number; removed: number }> {
  const candidates: { id: string; revision: string }[] = [];
  let cursor: string | undefined;
  do {
    const page = await ctx.services.storage.collection(CONTENT_COLLECTION).page({ limit: 100, cursor });
    if (page.status === "stale-cursor") throw conflict();
    for (const row of page.items) candidates.push({ id: row.id, revision: row.revision });
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  let removed = 0;
  for (const candidate of candidates) if (await discardIfUnreferenced(ctx, candidate.id, candidate.revision)) removed++;
  return { scanned: candidates.length, removed };
}

/** Save the user's deletion decision before crossing into host-owned storage.
 * Marking deletion does not require a still-readable cache. */
export async function markFeedRemoval(
  ctx: StorageCtx,
  url: string,
  expectedBookId?: string,
): Promise<FeedSubscription | null> {
  const { subscribed, subscription, kept, local } = await readBoth(ctx, url);
  const feed = subscription ? joined(subscription, subscribed?.bookId, local) : local?.removalId ? local : null;
  if (!feed) return null;
  if (expectedBookId !== undefined && feed.bookId !== expectedBookId)
    throw Object.assign(new Error("RSS subscription changed since approval"), { code: "reader/superseded" });
  if (feed.removalId) return feed;
  const marked = { ...feed, removalId: crypto.randomUUID() };
  const result = await ctx.services.storage.applyDocuments([
    {
      kind: "put",
      collection: COLLECTION,
      id: url,
      expectedRevision: kept?.revision ?? null,
      data: marked,
      bookId: feed.bookId || undefined,
    },
  ]);
  if (result.status !== "applied") throw conflict();
  return marked;
}

/** Finish the read-only scan before writes invalidate its cursor. Store only
 * pending records; ordinary feed loading keeps its existing UI ordering. */
export async function pendingFeedRemovals(ctx: StorageCtx): Promise<FeedSubscription[]> {
  const pending: FeedSubscription[] = [];
  let cursor: string | undefined;
  do {
    const page = await ctx.services.storage.collection(COLLECTION).page({ limit: 100, cursor });
    if (page.status === "stale-cursor") throw conflict();
    for (const row of page.items) {
      const feed = readFeed(row.data);
      if (!feed || feed.url !== row.id)
        throw Object.assign(new Error("Invalid RSS subscription"), { code: "plugin/invalid-data" });
      if (feed.removalId) pending.push(feed);
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return pending;
}
