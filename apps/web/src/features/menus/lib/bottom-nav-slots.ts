/** As many destinations as stand in equal slots, below a shelf's columns. */
const EQUAL_SLOTS = 3;

/**
 * How each of `count` destinations takes its share of a phone's bottom
 * navigation, which the bar and its preview in Settings have in common: three
 * in equal slots, more in the room their names need.
 */
export function bottomNavSlotClass(count: number): string {
  return count <= EQUAL_SLOTS ? "min-w-0 flex-1" : "min-w-0 flex-auto";
}

/** A name in it, filling its slot. The bar has no mark for the page you are on, so its name is heavier as well. */
export function bottomNavNameClass(current: boolean): string {
  return current ? "text-[15px] font-medium text-fg" : "text-[15px] font-normal text-fg-subtle";
}
