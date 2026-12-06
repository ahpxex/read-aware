import { expect, test } from "bun:test";
import type { MenuOverflowEntry } from "./MenuOverflow";

// Every "More" row names its kind. A widget handed over without one used to
// fall into a label-plus-trigger layout that repeated the row's icon and left
// the label dead (the shelf view and reading-mode picker rows). These
// expectations are checked by `tsc`, which the typecheck gate runs over tests.
test("a More menu entry must declare its row kind", () => {
  const widget = <span />;
  const entries: MenuOverflowEntry[] = [
    { id: "action", label: "Import", run: () => {} },
    { id: "row", row: widget },
    { id: "accessory", label: "Show covers", accessory: widget },
    // @ts-expect-error — a widget without a declared row kind
    { id: "bare", label: "Shelf view", node: widget },
    // @ts-expect-error — an action must say what running does
    { id: "inert", label: "Import", disabled: true },
    // @ts-expect-error — a row widget renders its own label; it is not also an action
    { id: "both", row: widget, run: () => {} },
    // @ts-expect-error — a control is either the row or beside the label, not both
    { id: "either", label: "Mode", row: widget, accessory: widget },
  ];
  expect(entries).toHaveLength(7);
});
