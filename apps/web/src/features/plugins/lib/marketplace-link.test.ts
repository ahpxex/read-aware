import { expect, test } from "bun:test";
import { createStore, getDefaultStore } from "jotai";
import { settingsOpenAtom, settingsSectionRequestAtom } from "@/state/ui";
import { parseMarketplaceLink, receiveMarketplaceLinks, requestedMarketplacePluginAtom } from "./marketplace-link";

test("only the site's plugin pages name a plugin", () => {
  expect(parseMarketplaceLink("https://readaware.app/plugins/word-count")).toBe("word-count");
  expect(parseMarketplaceLink("https://readaware.app/plugins/word-count/?ref=x#top")).toBe("word-count");
  expect(parseMarketplaceLink("https://readaware.app/zh-hant/plugins/word-count/")).toBe("word-count");
  expect(parseMarketplaceLink("readaware://plugins/word-count")).toBe("word-count");
  for (const other of [
    "https://readaware.app/plugins",
    "https://readaware.app/plugins/a/b",
    "https://readaware.app/docs/plugins/develop",
    "https://readaware.app/plugins/..%2Fetc",
    "http://readaware.app/plugins/word-count",
    "https://readaware.app.example.com/plugins/word-count",
    "readaware://plugin/word-count/open",
    "not a link",
  ])
    expect(parseMarketplaceLink(other)).toBeNull();
});

test("a link opens Settings on Plugins for its plugin; any other link changes nothing", () => {
  const store = getDefaultStore();
  const fresh = createStore();
  store.set(settingsOpenAtom, false);
  store.set(requestedMarketplacePluginAtom, null);

  receiveMarketplaceLinks(["readaware://auth/token"]);
  expect(store.get(settingsOpenAtom)).toBe(fresh.get(settingsOpenAtom));

  receiveMarketplaceLinks(["readaware://auth/token", "https://readaware.app/plugins/word-count"]);
  expect(store.get(requestedMarketplacePluginAtom)).toBe("word-count");
  expect(store.get(settingsSectionRequestAtom)).toBe("plugins");
  expect(store.get(settingsOpenAtom)).toBe(true);

  store.set(settingsOpenAtom, false);
  store.set(settingsSectionRequestAtom, null);
  store.set(requestedMarketplacePluginAtom, null);
});
