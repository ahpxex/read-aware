/**
 * The post-upgrade notice as the desktop app runs it: the dialog, its
 * once-per-version state (webview storage) and the changelog it fetches from
 * the landing site, with the running version answered natively
 * (`plugin:app|version`) and the site standing in through `fetch`.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { GENERAL_SETTINGS_KEY } from "@/features/settings/lib/general-settings";
import { WhatsNewDialog } from "./WhatsNewDialog";

const NOTICE_KEY = "read-aware-whats-new";

/** The site's changelog registry, as /changelog.json publishes it. */
const REGISTRY = [
  {
    version: "0.7.1",
    date: "2026-12-20",
    text: { en: { summary: "Reading reminders arrive.", notices: [], groups: [] } },
  },
];

let app: AppDom;
let savedFetch: typeof fetch;
let site: () => Promise<Response>;

beforeEach(async () => {
  app = await installAppDom();
  await seedLocalKV({ [GENERAL_SETTINGS_KEY]: null });
  // The last run was 0.7.0; this one is 0.7.1.
  app.window.localStorage.setItem(NOTICE_KEY, JSON.stringify({ lastSeenVersion: "0.7.0" }));
  app.native.answer("plugin:app|version", "0.7.1");
  site = async () => new Response(JSON.stringify(REGISTRY));
  savedFetch = globalThis.fetch;
  globalThis.fetch = (() => site()) as unknown as typeof fetch;
});
afterEach(async () => {
  globalThis.fetch = savedFetch;
  await app.cleanup();
});

test("the notice opens at once and fills in with the release's changelog", async () => {
  await app.render(<WhatsNewDialog />);

  await app.screen.findByRole("dialog", { name: "ReadAware is now v0.7.1" });
  expect(await app.screen.findByText("Reading reminders arrive.")).toBeDefined();
});

test("a notice closed while its changelog loads stays closed when the changelog arrives", async () => {
  const changelog = Promise.withResolvers<Response>();
  site = () => changelog.promise;
  await app.render(<WhatsNewDialog />);
  await app.screen.findByRole("dialog", { name: "ReadAware is now v0.7.1" });

  await app.user.click(app.screen.getByRole("button", { name: "Continue reading" }));
  await eventually(() => expect(app.screen.queryByRole("dialog")).toBeNull());
  changelog.resolve(new Response(JSON.stringify(REGISTRY)));
  await new Promise((resolve) => setTimeout(resolve, 50));

  expect(app.screen.queryByRole("dialog")).toBeNull();
  expect(JSON.parse(app.window.localStorage.getItem(NOTICE_KEY) ?? "{}").notice?.dismissed).toBe(true);
});

test("a changelog the site cannot give leaves the one-line notice", async () => {
  site = async () => {
    throw new TypeError("Failed to fetch");
  };
  await app.render(<WhatsNewDialog />);

  await app.screen.findByRole("dialog", { name: "ReadAware is now v0.7.1" });
  expect(await app.screen.findByText("Take a look at what changed in this release.")).toBeDefined();
});

test("a notice turned off in Settings is used up without showing", async () => {
  await seedLocalKV({ [GENERAL_SETTINGS_KEY]: JSON.stringify({ whatsNewDialog: false }) });
  await app.render(<WhatsNewDialog />);

  await eventually(() =>
    expect(JSON.parse(app.window.localStorage.getItem(NOTICE_KEY) ?? "{}").notice?.dismissed).toBe(true),
  );
  expect(app.screen.queryByRole("dialog")).toBeNull();
});
