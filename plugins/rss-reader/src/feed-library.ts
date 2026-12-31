import { fetchFeed, isHttpFeedUrl } from "./feed";
import { cachedContent, prepareContent } from "./content-cache";
import {
  discardUnreferencedContent,
  forgetLocalFeed,
  getFeed,
  getLocalFeed,
  loadFeeds,
  markFeedRemoval,
  pendingFeedRemovals,
  reclaimFeedContent,
  removeFeed,
  subscribedBook,
  unfollowedFeeds,
  upsertFeed,
} from "./storage";
import { PROVIDER_ID, type FeedSubscription, type RssPluginContext } from "./types";

const recoveries = new WeakMap<RssPluginContext["lifecycle"], Promise<unknown>>();
const queues = new WeakMap<RssPluginContext["lifecycle"], Map<string, Promise<unknown>>>();
function serial<T>(ctx: RssPluginContext, url: string, work: () => Promise<T>): Promise<T> {
  let queue = queues.get(ctx.lifecycle);
  if (!queue) {
    queue = new Map();
    queues.set(ctx.lifecycle, queue);
    // activate() is staging and cannot mutate storage. First actual work runs
    // after promotion; a failed recovery must not disable offline reading.
    const recovery = recoverFeedRemovals(ctx)
      .catch((error) => {
        console.warn("RSS removal recovery deferred", error);
      })
      .then(() => reclaimFeedContent(ctx))
      .catch((error) => {
        console.warn("RSS cache recovery deferred", error);
      });
    recoveries.set(ctx.lifecycle, recovery);
  }
  const next = (queue.get(url) ?? recoveries.get(ctx.lifecycle)!)
    .catch(() => {
      /* A failed operation must not block later explicit retries. */
    })
    .then(work);
  queue.set(url, next);
  const cleanup = () => {
    if (queue.get(url) === next) queue.delete(url);
  };
  void next.then(cleanup, cleanup);
  return next;
}

/**
 * The feed's book on this device: the one it has, or the one another device
 * made and the subscription names, given its source here. Null when neither is
 * on the shelf.
 */
async function bookHere(ctx: RssPluginContext, url: string): Promise<string | null> {
  const bookId = (await subscribedBook(ctx, url)) ?? (await getLocalFeed(ctx, url))?.bookId;
  if (!bookId) return null;
  return (await ctx.domains.library.commands.books.bindVirtualBook({ providerId: PROVIDER_ID, key: url, bookId }))
    .bookId;
}

async function saveRefresh(ctx: RssPluginContext, url: string, notify: boolean): Promise<FeedSubscription> {
  const existing = await getFeed(ctx, url);
  assertNotRemoving(existing);
  const { title, articles, content } = await fetchFeed(ctx, url);
  // A subscription ended on another device while the feed was fetched stays ended.
  if (existing && !(await getFeed(ctx, url))) throw removed();
  const shelved = await bookHere(ctx, url);
  const book = await ctx.domains.library.commands.books.addVirtualBook({
    providerId: PROVIDER_ID,
    key: url,
    title,
    author: "RSS",
  });
  const prepared = await prepareContent(url, content);
  const contentId = prepared.id;
  const now = new Date().toISOString();
  const pending = notify && (contentId !== existing?.contentId || existing.contentPending === true);
  let feed: FeedSubscription = {
    url,
    title,
    bookId: book.id,
    addedAt: existing?.addedAt || now,
    lastFetched: now,
    articles,
    contentId,
    ...(pending ? { contentPending: true } : {}),
  };
  try {
    // A new book is the one every device should have for this feed.
    await upsertFeed(ctx, feed, prepared.data, { subscribe: !existing || !shelved });
  } catch (error) {
    if (contentId !== existing?.contentId) await discardUnreferencedContent(ctx, contentId);
    throw error;
  }
  try {
    if (pending) {
      await ctx.domains.library.commands.books.invalidateVirtualBook({ providerId: PROVIDER_ID, key: url });
      const { contentPending: _pending, ...published } = feed;
      await upsertFeed(ctx, published);
      feed = published;
    }
  } finally {
    if (existing?.contentId && existing.contentId !== contentId)
      await discardUnreferencedContent(ctx, existing.contentId);
  }
  return feed;
}

const removed = () => Object.assign(new Error("RSS subscription was removed"), { code: "library/book-not-found" });

export function subscribe(ctx: RssPluginContext, rawUrl: string): Promise<FeedSubscription> {
  const url = rawUrl.trim();
  if (!isHttpFeedUrl(url)) return Promise.reject(new Error("Enter a valid http(s) feed URL"));
  return serial(ctx, url, () => saveRefresh(ctx, url, true));
}

/** Imports never refresh an existing subscription, even when two imports race. */
export function subscribeIfMissing(
  ctx: RssPluginContext,
  url: string,
): Promise<{ created: boolean; feed: FeedSubscription }> {
  if (!isHttpFeedUrl(url))
    return Promise.reject(Object.assign(new Error("Invalid feed URL"), { code: "plugin/invalid-input" }));
  return serial(ctx, url, async () => {
    const existing = await getFeed(ctx, url);
    assertNotRemoving(existing);
    if (existing) return { created: false, feed: existing };
    return { created: true, feed: await saveRefresh(ctx, url, true) };
  });
}

export function ensureBook(ctx: RssPluginContext, input: FeedSubscription): Promise<FeedSubscription> {
  return serial(ctx, input.url, async () => {
    const feed = await getFeed(ctx, input.url);
    if (!feed) throw removed();
    assertNotRemoving(feed);
    const shelved = await bookHere(ctx, feed.url);
    const book = await ctx.domains.library.commands.books.addVirtualBook({
      providerId: PROVIDER_ID,
      key: feed.url,
      title: feed.title,
      author: "RSS",
    });
    if (book.id === feed.bookId) return feed;
    const healed = { ...feed, bookId: book.id };
    await upsertFeed(ctx, healed, undefined, { subscribe: !shelved });
    return healed;
  });
}

export function loadFeedContent(ctx: RssPluginContext, url: string) {
  return serial(ctx, url, async () => {
    const feed = await getFeed(ctx, url);
    if (!feed) {
      // No longer followed, but its book is still on this shelf to be read.
      const kept = await getLocalFeed(ctx, url);
      const content = kept && (await cachedContent(ctx, kept));
      if (content) return content;
      throw removed();
    }
    assertNotRemoving(feed);
    const cached = await cachedContent(ctx, feed);
    if (cached) return cached;
    // First load of a pre-cache subscription establishes its initial snapshot;
    // invalidating from inside load would reject that same reader's opening.
    const seeded = await saveRefresh(ctx, url, false);
    const content = await cachedContent(ctx, seeded);
    if (!content) throw Object.assign(new Error("RSS content was not saved"), { code: "library/content-unavailable" });
    return content;
  });
}

export function unsubscribeFeed(ctx: RssPluginContext, url: string, expectedBookId?: string): Promise<void> {
  return serial(ctx, url, async () => {
    const feed = await markFeedRemoval(ctx, url, expectedBookId);
    if (feed) await finishFeedRemoval(ctx, feed);
    else
      await ctx.domains.library.commands.books.removeVirtualBook({ providerId: PROVIDER_ID, key: url, expectedBookId });
  });
}

/**
 * The reader took a feed's book off the shelf. That ends the subscription,
 * unless this was a second book for a feed whose subscription names another
 * one: two devices subscribed to it before they knew of each other.
 */
export async function forgetRemovedBook(ctx: RssPluginContext, bookId: string): Promise<FeedSubscription | null> {
  const feed = (await loadFeeds(ctx)).find((feed) => feed.bookId === bookId);
  if (!feed) return null;
  return serial(ctx, feed.url, async () => {
    const current = await getFeed(ctx, feed.url);
    if (current?.bookId !== bookId) return null;
    const named = await subscribedBook(ctx, feed.url);
    if (named && named !== bookId && !current.removalId) {
      const { bookId: other } = await ctx.domains.library.commands.books.bindVirtualBook({
        providerId: PROVIDER_ID,
        key: feed.url,
        bookId: named,
      });
      if (other) {
        await forgetLocalFeed(ctx, feed.url);
        return null;
      }
    }
    await removeFeed(ctx, feed.url, { bookId, removalId: current.removalId });
    return feed;
  });
}

/**
 * Brings this device in line with the subscriptions as they came in from the
 * others: books they made open here, and what is left of feeds ended there
 * goes. A feed ended there whose own book is still on this shelf goes on.
 * Answers whether every book has its source: a device that has just joined may
 * not know yet who made one.
 */
export async function followSubscriptions(ctx: RssPluginContext): Promise<boolean> {
  let settled = true;
  for (const feed of await loadFeeds(ctx)) {
    if (feed.lastFetched || feed.removalId) continue;
    try {
      await serial(ctx, feed.url, () => bookHere(ctx, feed.url));
    } catch (error) {
      if (!isHistoryPending(error)) throw error;
      settled = false;
    }
  }
  for (const { url } of await unfollowedFeeds(ctx)) {
    await serial(ctx, url, async () => {
      const feed = await getLocalFeed(ctx, url);
      if (!feed || feed.removalId || (await getFeed(ctx, url))) return;
      if (await ctx.domains.library.queries.books.get(feed.bookId))
        await upsertFeed(ctx, feed, undefined, { subscribe: true });
      else await forgetLocalFeed(ctx, url);
    });
  }
  return settled;
}

const FOLLOW_RETRY_MS = 15_000;
const FOLLOW_RETRIES = 40;

/**
 * Follows the subscriptions again until every book has its source, for the
 * minutes a device that has just joined takes to receive its history. After
 * that the hourly refresh does the same.
 */
export function createSubscriptionFollower(ctx: RssPluginContext, wait = FOLLOW_RETRY_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let tries = 0;
  const again = () => {
    clearTimeout(timer);
    if (tries >= FOLLOW_RETRIES) return;
    tries++;
    timer = setTimeout(() => {
      void followSubscriptions(ctx).then(
        (settled) => {
          if (!settled) again();
        },
        (error: unknown) => console.warn("RSS subscriptions could not be followed", error),
      );
    }, wait);
  };
  return {
    /** `reaction` is `ctx` for the change that is being answered. */
    async follow(reaction: RssPluginContext): Promise<void> {
      if (await followSubscriptions(reaction)) clearTimeout(timer);
      else {
        tries = 0;
        again();
      }
    },
    dispose: () => clearTimeout(timer),
  };
}

function isHistoryPending(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "library/book-history-pending";
}

export async function openFeed(ctx: RssPluginContext, input: FeedSubscription, articleId?: string): Promise<void> {
  let feed = await ensureBook(ctx, input);
  await loadFeedContent(ctx, feed.url);
  const current = await getFeed(ctx, feed.url);
  if (!current || (articleId && !current.articles.some((article) => article.id === articleId))) {
    throw Object.assign(new Error("RSS article no longer exists in this snapshot"), {
      code: "reader/target-not-found",
    });
  }
  feed = current;
  let session = await ctx.domains.reading.queries.session();
  if (session.bookId === feed.bookId && session.sessionId) {
    const source = await ctx.domains.library.queries.books.getContentState(feed.bookId);
    if (session.status !== "ready" || source.sourceRevision !== session.sourceRevision) {
      await ctx.domains.reading.commands.reload({ bookId: feed.bookId, sessionId: session.sessionId });
    }
  }
  await ctx.domains.reading.commands.openBook(feed.bookId);
  session = await ctx.domains.reading.queries.session();
  if (articleId)
    await ctx.domains.reading.commands.goTo({
      bookId: feed.bookId,
      href: articleId,
      contentVersion: session.location?.contentVersion,
    });
}

function assertNotRemoving(feed: FeedSubscription | null): void {
  if (feed?.removalId)
    throw Object.assign(new Error("RSS removal is pending; finish unsubscribe before opening or refreshing"), {
      code: "plugin/storage-conflict",
    });
}
async function finishFeedRemoval(ctx: RssPluginContext, feed: FeedSubscription): Promise<void> {
  const current = await getFeed(ctx, feed.url);
  if (!current) return;
  if (!feed.removalId || current.removalId !== feed.removalId || current.bookId !== feed.bookId) {
    throw Object.assign(new Error("RSS removal intent was replaced"), { code: "plugin/storage-conflict" });
  }
  // A book another device made may not have its source here yet, and only then can it be removed by it.
  if (feed.bookId)
    await ctx.domains.library.commands.books.bindVirtualBook({
      providerId: PROVIDER_ID,
      key: feed.url,
      bookId: feed.bookId,
    });
  await ctx.domains.library.commands.books.removeVirtualBook({
    providerId: PROVIDER_ID,
    key: feed.url,
    expectedBookId: feed.bookId || undefined,
  });
  await removeFeed(ctx, feed.url, { bookId: feed.bookId, removalId: feed.removalId });
}
export async function recoverFeedRemovals(ctx: RssPluginContext): Promise<void> {
  let failure: unknown;
  for (const feed of await pendingFeedRemovals(ctx)) {
    try {
      await finishFeedRemoval(ctx, feed);
    } catch (error) {
      failure ??= error;
      console.warn("RSS pending removal failed", error);
    }
  }
  if (failure) throw failure;
}

/** Automatic refresh completes a recorded removal instead of resubscribing.
 * Re-read under the same URL queue, since the initial listing can be stale. */
export function refreshFeed(ctx: RssPluginContext, url: string): Promise<FeedSubscription | null> {
  return serial(ctx, url, async () => {
    const feed = await getFeed(ctx, url);
    if (!feed) return null;
    if (feed.removalId) {
      await finishFeedRemoval(ctx, feed);
      return null;
    }
    // Its book went on another device, whose plugin will say what became of the
    // subscription. Refreshing does not put a book back; opening the feed does.
    if (!(await bookHere(ctx, url))) return null;
    return saveRefresh(ctx, url, true);
  });
}
