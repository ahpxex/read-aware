import { afterEach, beforeEach, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useTextUnitMenu } from "./useTextUnitMenu";

type Menu = ReturnType<typeof useTextUnitMenu>;
type Props = { modeActive: boolean; selectionLive: boolean };

const TAP = { left: 40, top: 80, width: 0, height: 0 };

let dom: JSDOM;
let root: Root;
let menu: Menu;
/** What every render handed the component, in order — each one is a frame. */
let frames: { props: Props; shown: boolean; anchor: unknown }[];
let saved: (readonly [string, PropertyDescriptor | undefined])[];

function Harness(props: Props) {
  menu = useTextUnitMenu(props);
  frames.push({ props, shown: menu.shown, anchor: menu.anchor });
  return null;
}

const render = (props: Props) => act(async () => root.render(createElement(Harness, props)));

beforeEach(async () => {
  dom = new JSDOM("<div id='root'></div>");
  const globals = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  saved = Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name, value] of Object.entries(globals))
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  frames = [];
  root = createRoot(dom.window.document.getElementById("root")!);
  await render({ modeActive: true, selectionLive: false });
});

afterEach(async () => {
  await act(async () => root.unmount());
  dom.window.close();
  for (const [name, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

test("a tap on the resting unit opens the menu there, and a second tap closes it", async () => {
  await act(async () => menu.toggle(TAP));
  expect(menu.anchor).toEqual(TAP);
  await act(async () => menu.toggle(TAP));
  expect(menu.anchor).toBeNull();
});

test("the relocate that follows the opening tap keeps the menu while the page holds", async () => {
  await act(async () => menu.toggle(TAP));
  // Android: the viewport settles after the tap, which reports a relocate on the same page.
  await act(async () => menu.relocated({ current: 12 }, { current: 12 }));
  expect(menu.anchor).toEqual(TAP);
  // The first relocate of a book has nothing to compare with.
  await act(async () => menu.relocated(null, { current: 3 }));
  expect(menu.anchor).toEqual(TAP);
  // A real page move takes the menu down with the layout it was anchored to.
  await act(async () => menu.relocated({ current: 12 }, { current: 13 }));
  expect(menu.anchor).toBeNull();
});

test("the menu and the selection menu never share a frame", async () => {
  await act(async () => menu.toggle(TAP));
  frames = [];
  await render({ modeActive: true, selectionLive: true });
  // Every frame with a live selection, including the one before any effect ran.
  const withSelection = frames.filter((frame) => frame.props.selectionLive);
  expect(withSelection.length).toBeGreaterThan(0);
  for (const frame of withSelection) {
    expect(frame.shown).toBe(false);
    expect(frame.anchor).toBeNull();
  }
  // The selection menu took over: the sentence menu stays closed after it goes.
  await render({ modeActive: true, selectionLive: false });
  expect(menu.anchor).toBeNull();
  expect(menu.shown).toBe(true);
});

test("turning the mode off closes the menu", async () => {
  await act(async () => menu.toggle(TAP));
  await render({ modeActive: false, selectionLive: false });
  expect(menu.shown).toBe(false);
  await render({ modeActive: true, selectionLive: false });
  expect(menu.anchor).toBeNull();
});
