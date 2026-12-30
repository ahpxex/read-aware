import type { FoliateView } from "./foliate-engine";

/**
 * Virtual locators prove an unchanged section; an old whole-book fraction does not.
 *
 * Whether the saved target still leads anywhere is asked before going there. A
 * navigation that says it did not arrive may also have been overtaken by one
 * asked for since, and then the reader is where that one led.
 */
export async function restoreReadingPosition(
  view: Pick<FoliateView, "resolveNavigation" | "goTo" | "goToFraction" | "init">,
  input: { virtual: boolean; reset: boolean; target: string | null; fraction: number; context?: object },
): Promise<void> {
  const target = input.reset && !input.virtual ? null : input.target;
  const fraction = input.reset || input.virtual ? 0 : input.fraction;
  const fallback = async () => {
    // A scrolled fixed-layout renderer already has its first page selected.
    // Relative next() skips that page; init() selects the first linear section.
    if (fraction > 0)
      await view.goToFraction(fraction, input.context).catch(() => view.init({ context: input.context }));
    else await view.init({ context: input.context });
  };
  // A target that cannot be read leads nowhere, like one that is gone: the fraction is next.
  const known = target ? await view.resolveNavigation(target).catch(() => undefined) : undefined;
  if (target && known) await view.goTo(target, input.context).then(() => undefined, fallback);
  else await fallback();
}
