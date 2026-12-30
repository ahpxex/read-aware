import { describe, expect, test } from "bun:test";
import {
  CORE_DESTINATION_IDS,
  CORE_MENU_DEFAULTS,
  CORE_OVERFLOW_DEFAULTS,
  resolveMenuLayouts,
  type MenuCatalog,
  defaultMenuConfig,
  type MenuConfig,
  type MenuItemRef,
} from "../state/menu-config";
import { menuItemMoves, menuItemPlacement, type MenuItemMove } from "./menu-item-moves";

const PAGE = "plugin:rss-reader:feeds";
const catalog: MenuCatalog = {
  known: {
    primaryNav: [...CORE_DESTINATION_IDS, PAGE],
    shelfHeader: [
      "core:search",
      "core:import",
      "core:importFolder",
      "core:viewControl",
      "core:settings",
      ...CORE_DESTINATION_IDS,
      PAGE,
    ],
    readerHeader: CORE_MENU_DEFAULTS.readerHeader,
    readerToolbar: [...CORE_MENU_DEFAULTS.readerToolbar, ...CORE_OVERFLOW_DEFAULTS.readerToolbar],
    selection: CORE_MENU_DEFAULTS.selection,
    agentComposer: CORE_OVERFLOW_DEFAULTS.agentComposer,
    readerComposer: CORE_OVERFLOW_DEFAULTS.readerComposer,
  },
  destinations: [...CORE_DESTINATION_IDS, PAGE],
  defaultVisible: {},
};

const defaults = (): MenuConfig => ({
  ...defaultMenuConfig(),
  primaryNav: { visible: [...CORE_MENU_DEFAULTS.primaryNav], overflow: [] },
  shelfHeader: { visible: [...CORE_MENU_DEFAULTS.shelfHeader], overflow: [...CORE_OVERFLOW_DEFAULTS.shelfHeader] },
  readerHeader: { visible: [...CORE_MENU_DEFAULTS.readerHeader], overflow: [] },
  readerToolbar: {
    visible: [...CORE_MENU_DEFAULTS.readerToolbar],
    overflow: [...CORE_OVERFLOW_DEFAULTS.readerToolbar],
  },
  selection: { visible: [...CORE_MENU_DEFAULTS.selection], overflow: [] },
});

/** A move's kind and where it goes, with whether the rules allow it. */
const summary = (moves: MenuItemMove[]) =>
  moves.map(({ kind, target, arrangement }) => ({ kind, ...target, ok: arrangement.ok }));

/** The move of `kind` (to `surface`, when several share the kind), applied. */
function apply(config: MenuConfig, item: MenuItemRef, kind: MenuItemMove["kind"], surface = item.surface) {
  const move = menuItemMoves(config, catalog, item).find(
    (candidate) => candidate.kind === kind && candidate.target.surface === surface,
  );
  if (!move?.arrangement.ok) throw new Error(`expected ${kind} to apply`);
  return resolveMenuLayouts(move.arrangement.config, catalog);
}

describe("an item's moves", () => {
  test("an item on a bar moves one place either way, or to the end of the More menu", () => {
    const item = { surface: "readerHeader", id: "core:find" } as const;
    expect(menuItemPlacement(defaults(), catalog, item)).toEqual({ zone: "visible", position: 2, count: 5 });
    expect(summary(menuItemMoves(defaults(), catalog, item))).toEqual([
      { kind: "earlier", surface: "readerHeader", zone: "visible", beforeId: "core:bookmark", ok: true },
      { kind: "later", surface: "readerHeader", zone: "visible", beforeId: "core:appearance", ok: true },
      { kind: "toOverflow", surface: "readerHeader", zone: "overflow", beforeId: null, ok: true },
    ]);

    expect(apply(defaults(), item, "earlier").readerHeader.visible.slice(0, 2)).toEqual(["core:find", "core:bookmark"]);
    expect(apply(defaults(), item, "later").readerHeader.visible.slice(1, 3)).toEqual(["core:navigator", "core:find"]);
    const tucked = apply(defaults(), item, "toOverflow").readerHeader;
    expect(tucked.visible).not.toContain("core:find");
    expect(tucked.overflow).toEqual(["core:find"]);
  });

  test("the ends offer no move past them", () => {
    const first = menuItemMoves(defaults(), catalog, { surface: "selection", id: "core:copy" });
    expect(first.map((move) => move.kind)).toEqual(["later", "toOverflow"]);
    const last = menuItemMoves(defaults(), catalog, { surface: "selection", id: "core:lookUp" });
    expect(last.map((move) => move.kind)).toEqual(["earlier", "toOverflow"]);
    // Moving the second-to-last later puts it at the end.
    const pastLast = apply(defaults(), { surface: "selection", id: "core:askAI" }, "later");
    expect(pastLast.selection.visible.slice(-2)).toEqual(["core:lookUp", "core:askAI"]);
  });

  test("an item in the More menu moves within it, or back to the end of its bar", () => {
    const item = { surface: "readerToolbar", id: "core:bookmark" } as const;
    expect(menuItemPlacement(defaults(), catalog, item)).toEqual({ zone: "overflow", position: 1, count: 1 });
    expect(summary(menuItemMoves(defaults(), catalog, item))).toEqual([
      { kind: "toBar", surface: "readerToolbar", zone: "visible", beforeId: null, ok: true },
    ]);
    expect(apply(defaults(), item, "toBar").readerToolbar.visible.at(-1)).toBe("core:bookmark");
  });

  test("what goes with a message moves from behind the + to beside the field, and back", () => {
    const item = { surface: "agentComposer", id: "core:image" } as const;
    expect(summary(menuItemMoves(defaults(), catalog, item))).toEqual([
      { kind: "toBar", surface: "agentComposer", zone: "visible", beforeId: null, ok: true },
    ]);
    const beside = apply(defaults(), item, "toBar");
    expect(beside.agentComposer).toEqual({ visible: ["core:image"], overflow: [] });
    // The other chat keeps its own arrangement.
    expect(beside.readerComposer).toEqual(defaults().readerComposer);
    expect(apply(beside, item, "toOverflow").agentComposer).toEqual({ visible: [], overflow: ["core:image"] });
  });

  test("a page crosses between the navigation and the shelf header, as a drag can take it", () => {
    const notes = { surface: "primaryNav", id: "core:annotations" } as const;
    // The navigation has no More menu of its own.
    expect(summary(menuItemMoves(defaults(), catalog, notes))).toEqual([
      { kind: "earlier", surface: "primaryNav", zone: "visible", beforeId: "core:agent", ok: true },
      { kind: "toBar", surface: "shelfHeader", zone: "visible", beforeId: null, ok: true },
    ]);
    const out = apply(defaults(), notes, "toBar", "shelfHeader");
    expect(out.primaryNav.visible).toEqual(["core:library", "core:agent"]);
    expect(out.shelfHeader.visible.at(-1)).toBe("core:annotations");

    const feeds = { surface: "shelfHeader", id: PAGE } as const;
    expect(summary(menuItemMoves(defaults(), catalog, feeds)).at(-1)).toEqual({
      kind: "toBar",
      surface: "primaryNav",
      zone: "visible",
      beforeId: null,
      ok: true,
    });
    expect(apply(defaults(), feeds, "toBar", "primaryNav").primaryNav.visible.at(-1)).toBe(PAGE);
    // An action that is not a page stays on its own surface.
    const search = menuItemMoves(defaults(), catalog, { surface: "shelfHeader", id: "core:search" });
    expect(search.every((move) => move.target.surface === "shelfHeader")).toBe(true);
  });

  test("a move the navigation's rules refuse is offered, refused", () => {
    const atCap: MenuConfig = {
      ...defaults(),
      primaryNav: { visible: ["core:library", "core:agent", "core:annotations", "core:stats"], overflow: [] },
    };
    const toNav = menuItemMoves(atCap, catalog, { surface: "shelfHeader", id: PAGE }).at(-1);
    expect(toNav?.target.surface).toBe("primaryNav");
    expect(toNav?.arrangement).toEqual({ ok: false, error: { surface: "primaryNav", rule: "maxVisible", limit: 4 } });

    // The other default pages were taken out, so they stay out.
    const alone: MenuConfig = {
      ...defaults(),
      primaryNav: { visible: ["core:library"], overflow: ["core:agent", "core:annotations"] },
    };
    expect(summary(menuItemMoves(alone, catalog, { surface: "primaryNav", id: "core:library" }))).toEqual([
      { kind: "toBar", surface: "shelfHeader", zone: "visible", beforeId: null, ok: false },
    ]);
  });

  test("an item the surface does not show has no moves", () => {
    expect(menuItemPlacement(defaults(), catalog, { surface: "selection", id: "core:gone" })).toBeNull();
    expect(menuItemMoves(defaults(), catalog, { surface: "selection", id: "core:gone" })).toEqual([]);
  });
});
