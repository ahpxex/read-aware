import { AppError, pluginOriginsAllow } from "@read-aware/core";

/**
 * The host's per-request gate over the grant grammar in
 * `@read-aware/core` (plugin-network-access): the initial URL and every
 * redirect hop must be HTTP(S) without credentials and inside the grant.
 */
export function authorizePluginNetworkUrl(origins: readonly string[], value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AppError("plugin/network-denied", "Network URL must be absolute HTTP(S)");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new AppError("plugin/network-denied", "Network URL scheme or credentials are not allowed");
  }
  if (!pluginOriginsAllow(origins, url)) {
    throw new AppError("plugin/network-denied", "Destination is outside the plugin's declared network access");
  }
  return url;
}
