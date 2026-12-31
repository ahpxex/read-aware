/** ReadAware's first-party RSS/Atom content provider and agent integration. */
import type { PluginModule } from "@read-aware/plugin-types";
import { registerAgentTools } from "./agent-tools";
import { createSubscriptionFollower, forgetRemovedBook, loadFeedContent } from "./feed-library";
import { localized, tr } from "./strings";
import { adoptSubscriptions, migrateLegacyFeeds, SUBSCRIPTIONS } from "./storage";
import { assertPluginCapabilities, PROVIDER_ID } from "./types";
import { addFeedView, rssPageView } from "./views";
import { isHttpFeedUrl } from "./feed";
import { REFRESH_SCHEDULE, refreshScheduledFeeds } from "./refresh";

let follower: ReturnType<typeof createSubscriptionFollower> | undefined;

const plugin: PluginModule = {
  async activate(ctx) {
    assertPluginCapabilities(ctx);
    ctx.contributions.uriHandlers.register({
      id: "subscribe",
      open: (request) => {
        if (
          request.parameters.length !== 1 ||
          request.parameters[0]?.key !== "url" ||
          !isHttpFeedUrl(request.parameters[0].value)
        )
          throw Object.assign(Error("Expected one HTTP feed URL"), { code: "plugin/invalid-input" });
        // External navigation opens a draft only; fetching and durable subscribe
        // remain in the form's explicit submit handler.
        return { view: addFeedView(ctx, request.parameters[0].value) };
      },
    });
    ctx.contributions.contentProviders.register({
      id: PROVIDER_ID,
      load: (url) => loadFeedContent(ctx, url),
    });
    ctx.contributions.headerActions.register({
      id: "feeds",
      title: localized("feedsTitle"),
      icon: "globe",
      surface: "shelf",
      presentation: "page",
      view: () => rssPageView(ctx),
    });
    ctx.domains.library.events.subscribe(
      "book.removed",
      async (event) => {
        try {
          const reaction = ctx.withEvent(event);
          assertPluginCapabilities(reaction);
          const feed = await forgetRemovedBook(reaction, event.payload.bookId);
          if (!feed) return;
          ctx.services.ui.showToast(tr(ctx.locale, "unsubscribedFrom", { title: feed.title }));
        } catch (error) {
          console.warn("RSS removed-book cleanup failed", error);
        }
      },
      { ruleId: "removed-book-cleanup" },
    );
    const following = createSubscriptionFollower(ctx);
    follower = following;
    // The page's cursor follows the whole collection, so one row hears of every change.
    ctx.services.storage.observeDocuments(
      { collection: SUBSCRIPTIONS, kind: "page", filter: { limit: 1 } },
      async (change, delivery) => {
        if (change.status === "error") {
          console.warn("RSS subscriptions could not be read again", change.errorCode);
          return;
        }
        const reaction = ctx.withEvent(delivery);
        assertPluginCapabilities(reaction);
        await following.follow(reaction);
      },
    );
    ctx.contributions.commands.register({
      id: "subscribe",
      title: localized("commandTitle"),
      icon: "globe",
      keywords: "rss atom feed subscribe",
      run: async () => ({ view: await rssPageView(ctx) }),
    });

    // Declared in manifest.schedules: subscribed feeds stay fresh without a
    // manual refresh — hourly while the app is open, catch-up on launch.
    ctx.services.schedules.bind(REFRESH_SCHEDULE, async (_run, delivery) => {
      if (delivery?.reaction?.status === "cycle") return;
      const reaction = ctx.withEvent(delivery);
      assertPluginCapabilities(reaction);
      await refreshScheduledFeeds(reaction);
    });

    registerAgentTools(ctx);
  },
  deactivate() {
    follower?.dispose();
  },
  async migrate(ctx, migration) {
    if (migration.direction !== "upgrade") return;
    const storage = { services: { storage: ctx.storage } };
    if (migration.fromVersion === 0) await migrateLegacyFeeds(storage);
    if (migration.fromVersion < 2) await adoptSubscriptions(storage);
  },
};

export default plugin;
