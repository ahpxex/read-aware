/**
 * Full-page container for a shelf header action registered with
 * `presentation: "page"` — the plugin analogue of the Stats surface: it
 * occupies the top-nav state (`plugin:<key>`), gets the header's back
 * affordance, and renders its view vocabulary in a centered column. If the
 * plugin vanishes (disabled/uninstalled) the page exits to the shelf.
 */
import { useEffect } from "react";
import { useAtomValue } from "jotai";
import { Stack } from "@read-aware/ui";
import { showPluginFailureToast } from "../lib/plugin-toast";
import { headerActionsAtom } from "../state/contributions";
import type { RegisteredHeaderAction } from "../lib/plugin-types";
import { PluginBlockPage, PluginPageHeading } from "./PluginBlockPage";
import { PluginViewRenderer } from "./PluginViewRenderer";
import { contributionText } from "@/i18n/plugin-text";
import { usePluginViewSource } from "../hooks/usePluginViewSource";
import { actionVisible } from "../lib/plugin-action-state";

export const PLUGIN_NAV_PREFIX = "plugin:";

type PluginPageHostProps = {
  /** The active top-nav value, e.g. `plugin:<pluginId>:<actionId>`. */
  navKey: string;
  onExit: () => void;
};

export function PluginPageHost({ navKey, onExit }: PluginPageHostProps) {
  const key = navKey.startsWith(PLUGIN_NAV_PREFIX) ? navKey.slice(PLUGIN_NAV_PREFIX.length) : navKey;
  const actions = useAtomValue(headerActionsAtom);
  const action =
    actions.find((entry) => entry.key === key && entry.surface === "shelf" && actionVisible(entry)) ?? null;
  useEffect(() => {
    if (!action) onExit();
  }, [action, onExit]);
  if (!action) return null;
  return action.block ? (
    <PluginBlockPage block={action.block} place="page" onExit={onExit} />
  ) : (
    <ActionPage action={action} onExit={onExit} />
  );
}

function ActionPage({ action, onExit }: { action: RegisteredHeaderAction; onExit: () => void }) {
  const { view, refresh: refreshView } = usePluginViewSource(
    action.view,
    true,
    () => action.view({}),
    () => {
      showPluginFailureToast(action.pluginName);
      onExit();
    },
  );
  const title = contributionText(action.title);

  return (
    <Stack
      gap="none"
      // A page scrolls as a page: content flows in the app scroll viewport
      // (title included), so the scrollbar lives at the window edge like on
      // every other full-page surface. Windowed lists virtualize against
      // that same viewport (VirtualRows).
      className="mx-auto w-full max-w-5xl px-6 py-8 pb-[calc(2rem+var(--ra-safe-bottom))]"
    >
      <PluginViewRenderer
        view={view}
        heading={<PluginPageHeading title={title} pluginName={contributionText(action.pluginName)} />}
        containerTitle={title}
        onClose={onExit}
        onRequestRefresh={refreshView}
        viewStateKey={action.key}
        scroll="flow"
      />
    </Stack>
  );
}
