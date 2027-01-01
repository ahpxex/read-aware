/** The reader's say before a plugin is installed (docs/plugins/plugin-system.md, "Consent"). */
import { atom, getDefaultStore } from "jotai";
import type { PluginBookAccess, PluginManifest } from "../lib/plugin-types";
import { installedPluginsAtom } from "./installed-plugins";

const store = getDefaultStore();

export type PluginInstallConsentRequest = {
  manifest: PluginManifest;
  books?: Array<{ id: string; title: string }>;
  /** The grant this plugin already holds on this device (an update or
   * reinstall), else all books. Consent starts from it, so approving an
   * update never silently widens a narrowed grant. */
  currentGrant: PluginBookAccess;
  /** The version installed on this device when the request is an update (or a reinstall), else absent. */
  installedVersion?: string;
  resolve: (approved: boolean, grant?: PluginBookAccess) => void;
};

export type PluginInstallConsentResult = {
  approved: boolean;
  grant: PluginBookAccess;
};

/** The pending consent dialog request; the host component consumes it. */
export const pluginInstallConsentAtom = atom<PluginInstallConsentRequest | null>(null);

/**
 * Every install path funnels through this gate: show the manifest's declared
 * permissions and resolve with the user's decision before any activation.
 */
export function requestInstallConsent(
  manifest: PluginManifest,
  signal?: AbortSignal,
  books: Array<{ id: string; title: string }> = [],
): Promise<PluginInstallConsentResult> {
  signal?.throwIfAborted();
  if (store.get(pluginInstallConsentAtom)) return Promise.reject(new Error("Plugin consent is already open"));
  return new Promise((resolve) => {
    const installed = store.get(installedPluginsAtom).find((plugin) => plugin.manifest.id === manifest.id);
    const request: PluginInstallConsentRequest = {
      manifest,
      books: books.map((book) => ({ id: book.id, title: book.title })),
      currentGrant: structuredClone(installed?.bookAccess ?? { mode: "all" }),
      ...(installed && !installed.manifestUnread ? { installedVersion: installed.manifest.version } : {}),
      resolve: (approved, grant = { mode: "all" }) => {
        signal?.removeEventListener("abort", abort);
        if (store.get(pluginInstallConsentAtom) === request) store.set(pluginInstallConsentAtom, null);
        resolve({ approved, grant });
      },
    };
    const abort = () => request.resolve(false);
    signal?.addEventListener("abort", abort, { once: true });
    store.set(pluginInstallConsentAtom, request);
  });
}
