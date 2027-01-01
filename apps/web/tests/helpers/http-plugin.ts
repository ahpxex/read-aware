import type { NativeCall, NativeShell } from "./native-shell";

/** One request as the app hands it to the HTTP plugin's `fetch` command. */
export type HttpPluginRequest = {
  method: string;
  url: string;
  headers: Array<[string, string]>;
  /** How many redirects the native client may follow; unset, as many as it does by itself. */
  maxRedirections?: number;
  /** The request body; empty when the request has none. */
  body: Uint8Array;
};

/**
 * Reads a `plugin:http|fetch` call as the Rust side does: the body is the
 * call's raw payload and the rest is JSON, percent-encoded, in its
 * `client-config` header.
 */
export function httpPluginRequest(args: unknown, headers: NativeCall["headers"]): HttpPluginRequest {
  const config = headers?.["client-config"];
  if (config === undefined) throw new Error("plugin:http|fetch was called without its client-config header");
  if (!(args instanceof Uint8Array)) throw new Error("plugin:http|fetch was called without a raw body");
  const {
    method,
    url,
    headers: sent,
    maxRedirections,
  } = JSON.parse(decodeURIComponent(config)) as Omit<HttpPluginRequest, "body">;
  return { method, url, headers: sent, maxRedirections, body: args };
}

/** Every request the app made through the HTTP plugin so far, in order. */
export function httpPluginRequests(native: NativeShell): HttpPluginRequest[] {
  return native.calls
    .filter((call) => call.command === "plugin:http|fetch")
    .map((call) => httpPluginRequest(call.args, call.headers));
}
