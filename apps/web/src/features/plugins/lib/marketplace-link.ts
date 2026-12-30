/**
 * Links to one marketplace plugin, `https://readaware.app/plugins/<id>`. The
 * site shows the plugin's page; on a phone with ReadAware installed the system
 * hands the link to the app instead, which opens the plugin in Settings. The
 * page's own button uses `readaware://plugins/<id>`, which a computer opens too.
 */
import { atom, getDefaultStore } from "jotai";
import { appLinkScheme } from "@/platform/app-identity";
import { settingsOpenAtom, settingsSectionRequestAtom } from "@/state/ui";

const SITE = "https://readaware.app";

/** The site has a plugin's page in each of its languages. */
const PLUGIN_PATH = /^(?:\/(?:zh|zh-hant|ja|fr|de|ru|es|ko|pt-br|it|tr))?\/plugins\/([a-z0-9][a-z0-9-]{0,63})\/?$/;

/** The plugin a link asked for, until the Plugins page shows it. */
export const requestedMarketplacePluginAtom = atom<string | null>(null);

export function parseMarketplaceLink(raw: string): string | null {
  if (!URL.canParse(raw)) return null;
  const url = new URL(raw);
  const path =
    url.origin === SITE
      ? url.pathname
      : url.protocol === `${appLinkScheme()}:` && url.hostname === "plugins"
        ? `/plugins${url.pathname}`
        : "";
  return PLUGIN_PATH.exec(path)?.[1] ?? null;
}

/** Opens the first marketplace link of `urls`; the others are for someone else. */
export function receiveMarketplaceLinks(urls: readonly string[]): void {
  const pluginId = urls.map(parseMarketplaceLink).find((id) => id !== null);
  if (!pluginId) return;
  const store = getDefaultStore();
  store.set(requestedMarketplacePluginAtom, pluginId);
  store.set(settingsSectionRequestAtom, "plugins");
  store.set(settingsOpenAtom, true);
}
