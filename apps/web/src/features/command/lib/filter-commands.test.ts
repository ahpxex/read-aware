import { expect, test } from "bun:test";
import type { CommandItem } from "./build-commands";
import { filterCommands } from "./filter-commands";

const action = (title: string) =>
  ({ id: title, kind: "action", group: "actions", title, run: () => {} }) as unknown as CommandItem;

test("a Turkish command is found whichever i was typed", () => {
  const items = [action("İçe aktar"), action("Işık teması"), action("Kitaplık")];
  const found = (query: string) =>
    filterCommands(items, query).flatMap((group) => group.items.map((item) => item.title));
  expect(found("içe")).toEqual(["İçe aktar"]);
  expect(found("IÇE AKTAR")).toEqual(["İçe aktar"]);
  expect(found("ışık")[0]).toBe("Işık teması");
  expect(found("KİTAPLIK")).toEqual(["Kitaplık"]);
});

test("letters in order find a title, and nothing by its keywords", () => {
  const folder = { ...action("Notes in a Folder"), keywords: "write markdown vault export reader" } as CommandItem;
  const found = (query: string) => filterCommands([folder], query).flatMap((group) => group.items);
  expect(found("ntfld")).toEqual([folder]);
  expect(found("markdown")).toEqual([folder]);
  expect(found("fowler")).toEqual([]);
  expect(found("mrkdwn")).toEqual([]);
});

test("settings wait to be asked for, and answer to their own names, not to their page's", () => {
  const setting = (title: string, keywords?: string) =>
    ({ id: title, kind: "setting", group: "settings", title, subtitle: "Settings · Reading", keywords }) as CommandItem;
  const items = [setting("Font size"), setting("Dark", "theme night mode")];
  const found = (query: string) => filterCommands(items, query).flatMap((group) => group.items);
  expect(found("")).toEqual([]);
  expect(found("font")).toEqual([items[0]!]);
  expect(found("night")).toEqual([items[1]!]);
  expect(found("reading")).toEqual([]);
  expect(found("settings")).toEqual([]);
  expect(found("fsz")).toEqual([]);
});
