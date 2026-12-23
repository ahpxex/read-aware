/**
 * The room a centred overlay (a dialog) keeps to the window's edges: 1rem at
 * the sides and 1.5rem above and below, 2rem from the `sm` width, on top of
 * the safe areas, so no part of it sits under a status bar, a display cutout or
 * a navigation bar. `--ra-overlay-room` is the height that leaves: a scrolling
 * region inside the overlay caps itself with it where `max-h-full` cannot reach.
 */
export const overlayInsetClassName = [
  "[--ra-overlay-x:1rem] [--ra-overlay-y:1.5rem] sm:[--ra-overlay-x:2rem] sm:[--ra-overlay-y:2rem]",
  "pt-[calc(var(--ra-overlay-y)+var(--ra-safe-top,0px))] pb-[calc(var(--ra-overlay-y)+var(--ra-safe-bottom,0px))]",
  "pl-[calc(var(--ra-overlay-x)+var(--ra-safe-left,0px))] pr-[calc(var(--ra-overlay-x)+var(--ra-safe-right,0px))]",
  "[--ra-overlay-room:calc(100vh_-_2*var(--ra-overlay-y)_-_var(--ra-safe-top,0px)_-_var(--ra-safe-bottom,0px))]",
].join(" ");
