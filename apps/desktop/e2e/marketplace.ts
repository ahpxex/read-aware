/**
 * The plugin marketplace is a public repository the page fetches from: the
 * tests list and serve their own plugins instead, and receive the reports.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type App, expect } from "@ahpx/understudy";
import { REPO_ROOT } from "./readaware";
import { closeSettings, openPhoneSettings } from "./ui";

const MIRRORS =
  /^https:\/\/(raw\.githubusercontent\.com\/ahpxex\/readaware-plugins\/main|cdn\.jsdelivr\.net\/gh\/ahpxex\/readaware-plugins@main)\//;
const REPORTS = "/v1/plugin-reports";

export interface Listed {
  id: string;
  name: string;
  version: string;
  [field: string]: unknown;
}

/** The plugin of `directory` as a release of `version`: what the marketplace lists, and its files. */
export function release(directory: string, version: string): { listed: Listed; files: Record<string, string> } {
  const manifest: Listed = {
    ...(JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8")) as Listed),
    version,
  };
  const { id, name, description, author, permissions } = manifest;
  return {
    listed: { id, name, version, description, author, permissions },
    files: {
      [`plugins/${id}/manifest.json`]: JSON.stringify(manifest),
      [`plugins/${id}/main.js`]: readFileSync(join(directory, "main.js"), "utf8"),
    },
  };
}

type MarketPage = {
  __market__?: { files: Record<string, string>; reports: unknown[]; refuse: boolean; away: boolean };
};

/** Serves `releases` to the page as the marketplace from now on, for as long as the page lives. */
export async function standInForMarketplace(app: App, releases: ReturnType<typeof release>[]): Promise<void> {
  const files = {
    "registry.json": JSON.stringify({ plugins: releases.map(({ listed }) => listed) }),
    ...Object.assign({}, ...releases.map((one) => one.files)),
  } as Record<string, string>;
  await app.evaluate(
    ({ files, mirrors, reportsPath }) => {
      const page = window as unknown as MarketPage;
      if (page.__market__) {
        page.__market__.files = files;
        return;
      }
      const market = (page.__market__ = { files, reports: [] as unknown[], refuse: false, away: false });
      const real = window.fetch.bind(window);
      const serve = async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        const path = url.replace(new RegExp(mirrors), "");
        if (path !== url) {
          if (market.away) throw new TypeError("Load failed");
          const body = market.files[path];
          return body === undefined ? new Response("", { status: 404 }) : new Response(body);
        }
        if (new URL(url, location.href).pathname.endsWith(reportsPath)) {
          if (market.refuse) return new Response("{}", { status: 500 });
          market.reports.push(JSON.parse(init?.body as string));
          return Response.json({ ok: true });
        }
        return real(input, init);
      };
      window.fetch = serve as typeof fetch;
    },
    { files, mirrors: MIRRORS.source, reportsPath: REPORTS },
  );
}

/** Installs one of the repository's plugins on a phone, which has no folder to install it from: from the marketplace. */
export async function installOnPhone(app: App, id: string, name: string): Promise<void> {
  await standInForMarketplace(app, [release(join(REPO_ROOT, "plugins", id, "dist"), "1.0.0")]);
  const settings = await openPhoneSettings(app, "Plugins");
  await settings.getByRole("tab", { name: "Marketplace" }).click();
  await settings.getByRole("button", { name: "Refresh" }).click();
  await settings
    .getByRole("tabpanel", { name: "Marketplace" })
    .getByRole("button", { name: "Install", exact: true })
    .click();
  const consent = app.getByRole("dialog", { name: `Install ${name}?` });
  await consent.getByRole("button", { name: "Install", exact: true }).click();
  await expect(app.getByRole("status").filter({ hasText: `${name} installed and enabled` })).toBeVisible();
  await closeSettings(app);
}

/** Whether the marketplace's keepers cannot be reached. */
export async function refuseReports(app: App, refuse: boolean): Promise<void> {
  await app.evaluate((refuse) => {
    const market = (window as unknown as MarketPage).__market__;
    if (market) market.refuse = refuse;
  }, refuse);
}

/** The reports sent so far. */
export function sentReports(app: App): Promise<unknown[]> {
  return app.evaluate(() => (window as unknown as MarketPage).__market__?.reports ?? []);
}

/** Whether the marketplace itself cannot be reached. */
export async function refuseListing(app: App, away: boolean): Promise<void> {
  await app.evaluate((away) => {
    const market = (window as unknown as MarketPage).__market__;
    if (market) market.away = away;
  }, away);
}
