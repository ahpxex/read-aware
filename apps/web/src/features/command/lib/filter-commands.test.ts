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
