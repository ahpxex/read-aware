/** What an action bar's parts take of its width, in CSS pixels, as `ActionBar` draws them. */
export type ActionBarSizes = {
  /** An icon button, "more" included. */
  action: number;
  /** One of the leading choices (a mark's colors). */
  lead: number;
  /** Between neighbours, dividers included. */
  gap: number;
};

export const POINTER_SIZES: ActionBarSizes = { action: 28, lead: 28, gap: 2 };
/** A fingertip's room each; the colors stand a little closer, which leaves a phone three actions beside them. */
export const FINGER_SIZES: ActionBarSizes = { action: 40, lead: 36, gap: 0 };

/** A hairline with its margins. */
const DIVIDER = 5;
/** The bar's own padding and border, both sides. */
const FRAME = 10;

export type ActionBarParts = {
  /** Choices ahead of the actions, set apart by a divider. */
  lead: number;
  /** For each action in order, whether a plugin brought it: the first of those stands behind a divider. */
  actions: readonly { plugin: boolean }[];
  /** "More" has entries of its own, so it shows even when every action fits. */
  hasMore: boolean;
  /** An action after "more", set apart by a divider, that is always in the bar. */
  hasTrail: boolean;
};

/**
 * How many of the actions fit in one row `room` pixels wide. The rest go
 * behind "more", from the tail: a bar never breaks into a second row, which
 * would cover twice the text and leave its last button alone there.
 */
export function actionBarCapacity(parts: ActionBarParts, room: number, sizes: ActionBarSizes): number {
  const { lead, actions, hasMore, hasTrail } = parts;
  for (let count = actions.length; count > 0; count -= 1) {
    const shown = actions.slice(0, count);
    const more = hasMore || count < actions.length;
    const buttons = count + (more ? 1 : 0) + (hasTrail ? 1 : 0);
    const dividers = (lead > 0 ? 1 : 0) + (hasTrail ? 1 : 0) + (shown.some((action) => action.plugin) ? 1 : 0);
    const gaps = lead + buttons + dividers - 1;
    const width = FRAME + lead * sizes.lead + buttons * sizes.action + dividers * DIVIDER + gaps * sizes.gap;
    if (width <= room) return count;
  }
  return 0;
}
