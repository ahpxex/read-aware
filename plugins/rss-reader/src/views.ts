/**
 * Host-rendered surfaces. The root is the subscriptions themselves — a
 * searchable list with its management commands at the list edge; adding and
 * importing are pushed views, not permanent page furniture. Each feed opens
 * as a detail view: provenance in metadata, commands as detail actions, and
 * the articles as the content. All copy resolves against the live app locale.
 */
import type {
  PluginBlocksView,
  PluginDetailView,
  PluginFormView,
  PluginListItem,
  PluginListView,
  PluginView,
} from "@read-aware/plugin-types";
import { isHttpFeedUrl } from "./feed";
import { openFeed, refreshFeed, subscribe, unsubscribeFeed } from "./feed-library";
import { feedUrlsFromOpml } from "./opml";
import { importOpml, type OpmlImportResult } from "./opml-import";
import { pickOpmlText } from "./opml-file";
import { articlesTag, tr } from "./strings";
import { getFeed, loadFeeds, SUBSCRIPTIONS } from "./storage";
import type { FeedSubscription, RssPluginContext } from "./types";
import { refreshAllFeeds } from "./refresh";
import { refreshScheduleView } from "./schedule-view";
import { scheduleCopy } from "./schedule-strings";

function formatWhen(ctx: RssPluginContext, iso: string | undefined, style: "date" | "dateTime"): string | undefined {
  if (!iso) return undefined;
  const value = new Date(iso);
  if (Number.isNaN(value.getTime())) return undefined;
  try {
    return new Intl.DateTimeFormat(ctx.locale, {
      dateStyle: "medium",
      ...(style === "dateTime" ? { timeStyle: "short" } : {}),
    }).format(value);
  } catch {
    return iso.slice(0, 10);
  }
}

export function addFeedView(ctx: RssPluginContext, initialUrl = ""): PluginFormView {
  return {
    kind: "form",
    title: tr(ctx.locale, "addFeed"),
    fields: [
      {
        kind: "text",
        id: "url",
        value: initialUrl,
        label: tr(ctx.locale, "feedUrlLabel"),
        placeholder: "https://example.com/feed.xml",
        inputMode: "url",
        helperText: tr(ctx.locale, "addFeedHelper"),
      },
    ],
    submitLabel: tr(ctx.locale, "subscribe"),
    onSubmit: async (values) => {
      const url = String(values.url ?? "").trim();
      if (!isHttpFeedUrl(url)) {
        return { fieldErrors: { url: tr(ctx.locale, "invalidUrl") } };
      }
      if (await getFeed(ctx, url)) {
        return { fieldErrors: { url: tr(ctx.locale, "alreadySubscribed") } };
      }
      const feed = await subscribe(ctx, url);
      return {
        toast: tr(ctx.locale, "subscribedTo", { title: feed.title }),
        view: await rssPageView(ctx),
        navigation: "reset",
      };
    },
  };
}

/** One way in for both forms of an export: a file fills the text in, and nothing is subscribed before Import. */
export function importOpmlView(ctx: RssPluginContext, initialText = ""): PluginBlocksView {
  return {
    kind: "blocks",
    title: tr(ctx.locale, "importOpml"),
    blocks: [
      { kind: "text", text: tr(ctx.locale, "opmlHelper"), tone: "muted" },
      {
        kind: "actions",
        actions: [
          {
            id: "import-file",
            label: tr(ctx.locale, "chooseOpmlFile"),
            icon: "file",
            run: async () => {
              const text = await pickOpmlText(ctx);
              return text === null ? undefined : { view: importOpmlView(ctx, text), navigation: "replace" };
            },
          },
        ],
      },
      importOpmlForm(ctx, initialText),
    ],
  };
}

function importOpmlForm(ctx: RssPluginContext, initialText: string): PluginFormView {
  return {
    kind: "form",
    fields: [
      {
        kind: "textarea",
        id: "opml",
        label: tr(ctx.locale, "opmlText"),
        value: initialText,
        rows: 8,
        placeholder: '<opml version="2.0">…',
      },
    ],
    submitLabel: tr(ctx.locale, "importAction"),
    onSubmit: async (values) => {
      const text = String(values.opml ?? "").trim();
      if (!text) return { fieldErrors: { opml: tr(ctx.locale, "pasteOpml") } };

      const urls = feedUrlsFromOpml(text);
      if (urls.length === 0) {
        return { fieldErrors: { opml: tr(ctx.locale, "noUrlsInOpml") } };
      }

      return { view: opmlResultView(ctx, text, await importOpml(ctx, text)), navigation: "replace" };
    },
  };
}

function opmlResultView(ctx: RssPluginContext, text: string, result: OpmlImportResult): PluginDetailView {
  return {
    kind: "detail",
    title: tr(ctx.locale, "importOpml"),
    content: [
      {
        kind: "text",
        text: tr(ctx.locale, "importSummary", {
          added: result.added,
          existing: result.existing,
          failed: result.failed,
        }),
      },
      ...(result.items.length < result.total
        ? [
            {
              kind: "text" as const,
              variant: "caption" as const,
              tone: "muted" as const,
              text: tr(ctx.locale, "importRange", {
                from: result.offset + 1,
                to: result.offset + result.items.length,
                total: result.total,
              }),
            },
          ]
        : []),
      {
        kind: "list",
        items: result.items.map((item) => ({
          id: item.url,
          title: item.url,
          subtitle: tr(
            ctx.locale,
            item.status === "added" ? "importAdded" : item.status === "existing" ? "alreadySubscribed" : "importFailed",
          ),
          onSelect: () => ({
            view: {
              kind: "detail",
              title: item.url,
              content:
                item.status === "failed"
                  ? [{ kind: "error", code: item.errorCode }]
                  : [
                      { kind: "text", text: item.title },
                      ...(item.contentPending
                        ? [{ kind: "text" as const, text: tr(ctx.locale, "pendingPublication") }]
                        : []),
                    ],
            },
          }),
        })),
      },
    ],
    actions: [
      ...(result.nextOffset !== null
        ? [
            {
              id: "next",
              icon: "arrow-right",
              label: tr(ctx.locale, "importNext"),
              run: async () => ({
                view: opmlResultView(ctx, text, await importOpml(ctx, text, result.nextOffset!)),
                navigation: "replace" as const,
              }),
            },
          ]
        : []),
      {
        id: "done",
        icon: "list",
        label: tr(ctx.locale, "subscriptions"),
        run: async () => ({ view: await rssPageView(ctx), navigation: "reset" }),
      },
    ],
  };
}

export function feedDetailView(ctx: RssPluginContext, feed: FeedSubscription): PluginDetailView {
  if (feed.removalId)
    return {
      kind: "detail",
      title: feed.title,
      content: [{ kind: "text", text: tr(ctx.locale, "pendingRemoval") }],
      actions: [
        {
          id: "remove",
          label: tr(ctx.locale, "finishRemoval"),
          icon: "trash",
          variant: "danger",
          run: async () => {
            await unsubscribeFeed(ctx, feed.url, feed.bookId);
            return {
              toast: tr(ctx.locale, "unsubscribedFrom", { title: feed.title }),
              view: await rssPageView(ctx),
              navigation: "reset",
            };
          },
        },
      ],
    };
  const articleItems: PluginListItem[] = feed.articles.map((article) => ({
    id: article.id,
    title: article.title,
    subtitle: formatWhen(ctx, article.publishedAtIso, "date"),
    icon: "article",
    onSelect: async () => {
      await openFeed(ctx, feed, article.id);
      return { close: true };
    },
  }));

  return {
    kind: "detail",
    title: feed.title,
    metadata: [
      { kind: "label", label: tr(ctx.locale, "metaFeed"), value: feed.url, icon: "globe" },
      {
        kind: "label",
        label: tr(ctx.locale, "metaUpdated"),
        value: formatWhen(ctx, feed.lastFetched, "dateTime") ?? "—",
        icon: "calendar",
      },
    ],
    actions: [
      {
        id: "open",
        label: tr(ctx.locale, "openAsBook"),
        icon: "book-open",
        variant: "solid",
        priority: "primary",
        run: async () => {
          await openFeed(ctx, feed);
          return { close: true };
        },
      },
      {
        id: "refresh",
        label: tr(ctx.locale, "refresh"),
        icon: "arrows-clockwise",
        priority: "secondary",
        run: async () => {
          const fresh = await refreshFeed(ctx, feed.url);
          if (!fresh) return { view: await rssPageView(ctx), navigation: "reset" };
          return {
            toast: tr(ctx.locale, "feedRefreshed"),
            view: feedDetailView(ctx, fresh),
            navigation: "replace",
          };
        },
      },
      {
        id: "remove",
        label: tr(ctx.locale, "unsubscribe"),
        icon: "trash",
        variant: "danger",
        priority: "secondary",
        run: async () => {
          await unsubscribeFeed(ctx, feed.url, feed.bookId);
          return {
            toast: tr(ctx.locale, "unsubscribedFrom", { title: feed.title }),
            view: await rssPageView(ctx),
            navigation: "reset",
          };
        },
      },
    ],
    content: [
      {
        kind: "list",
        searchable: feed.articles.length > 8,
        searchPlaceholder: tr(ctx.locale, "searchArticles"),
        emptyText: tr(ctx.locale, "emptyArticles"),
        items: articleItems,
      },
    ],
  };
}

/** The site a feed comes from, which tells two feeds apart better than the rest of its address. */
function siteOf(url: string): string {
  return URL.canParse(url) ? new URL(url).host.replace(/^www\./, "") : url;
}

/** The subscriptions, kept up with those another device adds or ends while the list is open. */
export async function rssPageView(ctx: RssPluginContext): Promise<PluginListView & Pick<PluginView, "live">> {
  return {
    ...(await subscriptionList(ctx)),
    live: {
      subscribe(channel) {
        let revision = 0;
        return ctx.services.storage.observeDocuments(
          { collection: SUBSCRIPTIONS, kind: "page", filter: { limit: 1 } },
          async (change) => {
            if (change.status === "error") {
              console.warn("RSS subscriptions could not be read again", change.errorCode);
              return;
            }
            await ctx.services.ui.publishView(channel, { revision: ++revision, view: await subscriptionList(ctx) });
          },
        );
      },
    },
  };
}

async function subscriptionList(ctx: RssPluginContext): Promise<PluginListView> {
  const feeds = await loadFeeds(ctx);
  const items: PluginListItem[] = feeds.map((feed) => ({
    id: feed.url,
    title: feed.title,
    subtitle: `${siteOf(feed.url)} · ${articlesTag(ctx.locale, feed.articles.length)}`,
    icon: "globe",
    // Find a feed by what it published; the host caps keywords at 40.
    keywords: feed.articles.slice(0, 40).map((article) => article.title),
    accessories: feed.removalId ? [{ kind: "tag", text: tr(ctx.locale, "finishRemoval") }] : undefined,
    onSelect: () => ({ view: feedDetailView(ctx, feed) }),
  }));

  return {
    kind: "list",
    searchable: feeds.length > 5,
    searchPlaceholder: tr(ctx.locale, "searchSubscriptions"),
    emptyText: tr(ctx.locale, "emptySubscriptions"),
    items,
    actions: [
      {
        id: "add",
        label: tr(ctx.locale, "addFeed"),
        icon: "plus",
        priority: "primary",
        run: () => ({ view: addFeedView(ctx) }),
      },
      ...(feeds.length > 0
        ? [
            {
              id: "refresh-all",
              label: tr(ctx.locale, "refreshAll"),
              icon: "arrows-clockwise",
              run: async () => ({
                toast: await refreshAllFeeds(ctx),
                view: await rssPageView(ctx),
                navigation: "replace" as const,
              }),
            },
          ]
        : []),
      {
        id: "schedule",
        label: scheduleCopy(ctx.locale).title,
        icon: "clock",
        run: async () => ({ view: await refreshScheduleView(ctx) }),
      },
      {
        id: "import",
        label: tr(ctx.locale, "importOpml"),
        icon: "download-simple",
        run: () => ({ view: importOpmlView(ctx) }),
      },
    ],
  };
}
