import { describe, expect, test } from "bun:test";
import {
  normalizeCommand,
  normalizeContextAction,
  normalizeHeaderAction,
  normalizeSelectionAction,
  normalizeUriHandler,
} from "./contribution-input";

const run = () => undefined;
const refused = expect.objectContaining({ code: "plugin/invalid-input" });

const KINDS = [
  ["selection action", normalizeSelectionAction, { id: "a", title: "A", run }, "run"],
  ["header action", normalizeHeaderAction, { id: "a", title: "A", surface: "shelf", view: run }, "view"],
  ["context action", normalizeContextAction, { id: "a", title: "A", surface: "book", run }, "run"],
  ["command", normalizeCommand, { id: "a", title: "A", run }, "run"],
] as const;

test("a selection action may also speak of the words by itself, in what can be called", () => {
  const read = (extra: object) => normalizeSelectionAction({ id: "a", title: "A", run, ...extra } as never);
  expect(read({ glance: run })).toMatchObject({ glance: run });
  expect(read({})).not.toHaveProperty("glance");
  expect(() => read({ glance: "at once" })).toThrow(refused);
});

describe.each(KINDS)("a %s", (_, normalize, valid, callback) => {
  const read = (extra: object) => normalize({ ...valid, ...extra } as never) as Record<string, unknown>;

  test("keeps what it declares and nothing else", () => {
    const title = { default: "A", translations: { de: "Ä" } };
    const state = { revision: 2, visible: true, enabled: false };
    const read1 = read({ title, icon: "book", state, pluginId: "someone-else", key: "someone-else:a" });
    expect(read1).toMatchObject({ id: "a", title, icon: "book", state, [callback]: run });
    expect(read1).not.toHaveProperty("pluginId");
    expect(read1).not.toHaveProperty("key");
  });

  test.each([
    ["no id", { id: undefined }],
    ["an empty id", { id: " " }],
    ["an id of several lines", { id: "a\nb" }],
    ["no title", { title: "" }],
    ["a title without its own words", { title: { translations: { de: "Ä" } } }],
    ["a state that is none", { state: {} }],
    ["nothing to call", { [callback]: undefined }],
  ])("is refused with %s", (_, extra) => {
    expect(() => read(extra)).toThrow(refused);
  });

  test("is refused when it is no object at all", () => {
    for (const value of [undefined, null, "a", []]) expect(() => normalize(value as never)).toThrow(refused);
  });
});

test("a header action opens where its surface can show it", () => {
  const at = (surface: string, presentation?: string) =>
    normalizeHeaderAction({ id: "a", title: "A", view: run, surface, presentation } as never).presentation;
  expect(at("shelf")).toBe("popup");
  expect(at("shelf", "page")).toBe("page");
  expect(at("reader", "page")).toBe("popup");
  expect(at("reader", "panel")).toBe("panel");
  expect(at("agent", "page")).toBe("popup");
  expect(() => at("shelf", "panel")).toThrow(refused);
  expect(() => at("settings")).toThrow(refused);
});

test("a command's default shortcut is read, and a shape that is none is left out", () => {
  const shortcut = (defaultShortcut: unknown) =>
    normalizeCommand({ id: "a", title: "A", run, defaultShortcut } as never).defaultShortcut;
  expect(shortcut({ key: "K", mod: true })).toEqual({ key: "k", mod: true });
  for (const junk of ["k", { key: "" }, { mod: true }, 3]) expect(shortcut(junk)).toBeUndefined();
});

test("a URI handler's id can stand in a link", () => {
  const open = () => undefined;
  expect(normalizeUriHandler({ id: "open_book-2", open })).toEqual({ id: "open_book-2", open });
  for (const id of ["Open", "a/b", "", undefined])
    expect(() => normalizeUriHandler({ id, open } as never)).toThrow(refused);
});
