/**
 * `ctx.services.ui.liveView`: a view that keeps itself up to date. It runs on the
 * plugin's side of the sandbox, over the channel and revisions of a view's
 * `live` and `ui.publishView`, so that no plugin keeps those itself.
 */
import type { PluginContext, PluginReactionEvent, PluginView, PluginViewContent } from "@read-aware/plugin-types";

type Ui = PluginContext["services"]["ui"];

/** `publish` sends a snapshot; for a change that came with an event, in that event's context. */
export function createLiveView(publish: (event: PluginReactionEvent | undefined) => Ui["publishView"]): Ui["liveView"] {
  return async <V extends PluginViewContent>(
    render: () => V | Promise<V>,
    follow: Parameters<Ui["liveView"]>[1],
  ): Promise<V & Pick<PluginView, "live">> => ({
    ...(await render()),
    live: {
      async subscribe(channel) {
        let active = true;
        let revision = 0;
        let sending = false;
        let sent: Promise<void> = Promise.resolve();
        let stale = false;
        let latest: PluginReactionEvent | undefined;

        const send = async () => {
          sending = true;
          while (stale && active) {
            stale = false;
            const event = latest;
            latest = undefined;
            try {
              const view = await render();
              if (!active) break;
              const receipt = await publish(event)(channel, { revision: ++revision, view });
              if (receipt.status === "inactive") active = false;
            } catch (error) {
              // What is shown stays; the next change tries again.
              console.warn("An open view could not be brought up to date", error);
            }
          }
          // In the same step as the last look at `stale`: a change right after starts anew.
          sending = false;
        };
        const changed = (event?: PluginReactionEvent): Promise<void> => {
          // Showing what the plugin's own showing brought about would go round for ever.
          if (event?.reaction?.status === "cycle") return Promise.resolve();
          if (!active) return Promise.resolve();
          stale = true;
          latest = event ?? latest;
          if (!sending) sent = send();
          return sent;
        };

        const followed = await follow(changed);
        let subscriptions = Array.isArray(followed) ? followed : [followed];
        // What changed between opening and being followed.
        void changed();
        return {
          dispose() {
            active = false;
            for (const subscription of subscriptions) subscription.dispose();
            subscriptions = [];
          },
        };
      },
    },
  });
}
