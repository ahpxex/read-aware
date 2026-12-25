/**
 * The marketplace browser (settings → Plugins → Marketplace): lists the
 * community registry, installs/updates with one click. Community plugins land
 * in the registry repo via pull request (Raycast model) — this surface only
 * reads it.
 *
 * This half owns the effects — fetching the registry, the consent gate, the
 * install call and its toasts (useMarketplaceRegistry / useMarketplaceInstall).
 * The rendering lives in `PluginMarketplaceView`.
 */
import { useState } from "react";
import { useAtom, useAtomValue } from "jotai";
import { contributionText, pluginNameText } from "@/i18n/plugin-text";
import { isTauri } from "@/platform/environment";
import { libraryBooksAtom } from "@/features/library/state/library-store";
import { useMarketplaceInstall } from "../hooks/useMarketplaceInstall";
import { useMarketplaceRegistry } from "../hooks/useMarketplaceRegistry";
import { usePluginReport } from "../hooks/usePluginReport";
import { requestedMarketplacePluginAtom } from "../lib/marketplace-link";
import { installedPluginsAtom } from "../state/plugin-store";
import { PluginMarketplaceView } from "./PluginMarketplaceView";
import { PluginReportDialog } from "./PluginReportDialog";

type PluginMarketplaceProps = {
  /** Bumped by the hosting panel's Refresh action to re-fetch the registry. */
  refreshToken?: number;
};

export function PluginMarketplace({ refreshToken = 0 }: PluginMarketplaceProps) {
  const installed = useAtomValue(installedPluginsAtom);
  const libraryBooks = useAtomValue(libraryBooksAtom);
  const [query, setQuery] = useState("");
  const { state, reload } = useMarketplaceRegistry({ refreshToken });
  const { installing, install } = useMarketplaceInstall(libraryBooks.map(({ id, title }) => ({ id, title })));

  const report = usePluginReport();
  // A link to one plugin shows that one until the reader searches.
  const [linked, setLinked] = useAtom(requestedMarketplacePluginAtom);

  return (
    <>
      <PluginMarketplaceView
        state={state}
        installed={installed}
        installing={installing}
        query={linked ?? query}
        onQueryChange={(next) => {
          setLinked(null);
          setQuery(next);
        }}
        linked={linked}
        desktop={isTauri()}
        onRetry={() => void reload()}
        onInstall={(entry) => void install(entry)}
        onReport={(entry) => report.ask({ id: entry.id, name: pluginNameText(entry), version: entry.version })}
      />
      <PluginReportDialog
        open={report.open}
        pluginName={report.plugin ? contributionText(report.plugin.name) : ""}
        sending={report.sending}
        failed={report.failed}
        onClose={report.cancel}
        onSend={(draft) => void report.send(draft)}
      />
    </>
  );
}
