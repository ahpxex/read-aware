/** Non-sensitive host facts. No book, account, endpoint or hardware identifiers. */
export type HostEnvironmentSnapshot = {
  revision: number;
  /** Session 2.19 adds "mobile" (the Android/iOS app); earlier hosts reported it as "desktop". */
  runtime: "desktop" | "mobile" | "preview";
  /** Session 2.19 adds "android" and "ios"; earlier hosts reported them as "unknown" or a desktop OS. */
  platform: "macos" | "windows" | "linux" | "android" | "ios" | "unknown";
  locale: string;
  timeZone: string | null;
  /** Minutes east of UTC, including the current daylight-saving offset. */
  utcOffsetMinutes: number;
  /** OS/WebView hint only, never a claim that sync or a model endpoint is reachable. */
  networkHint: "online" | "offline" | "unknown";
};
