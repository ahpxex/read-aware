/**
 * A padded surface (Dialog, Popover) insets its content by
 * `--ra-surface-inset`, which it defines on its panel. A caller that wants a
 * different inset sets the variable (`[--ra-surface-inset:1.5rem]`), not a
 * `p-*` class, so whatever bleeds to the edge bleeds by the same amount.
 *
 * A scrolling region inside such a surface takes `surfaceBleedClassName`: it
 * reaches out to the panel's sides, so its scrollbar sits at the border rather
 * than an inset's width inside it, and pads its content back by the same
 * inset, so nothing it shows moves. Outside a padded surface the variable is
 * unset and the class does nothing.
 */
export const surfaceBleedClassName = "-mx-[var(--ra-surface-inset,0px)] px-[var(--ra-surface-inset,0px)]";
