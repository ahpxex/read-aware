/** Steps of a walk that looks at every screen of the app, on a desktop and on a phone. */
import type { App } from "@ahpx/understudy";

/** Waits until nothing on the screen moves or loads any more. */
export const rest = (app: App) =>
  app.evaluate(async () => {
    const until = Date.now() + 3_000;
    const moving = () =>
      document
        .getAnimations()
        .some(
          (animation) =>
            animation.playState === "running" && Number.isFinite(Number(animation.effect?.getComputedTiming().endTime)),
        );
    // A page a plugin draws arrives after the page around it.
    const loading = () =>
      [...document.querySelectorAll("svg[role=status]")].some((spinner) => spinner.checkVisibility());
    do await new Promise((resolve) => setTimeout(resolve, 100));
    while ((moving() || loading()) && Date.now() < until);
  });

/** Scrolls the page or the dialog on top to its `step`th screenful; false past its end. */
export const scrollTo = (app: App, step: number) =>
  app.evaluate((step: number) => {
    const top = [...document.querySelectorAll("[role=dialog]")].filter((dialog) => dialog.checkVisibility()).at(-1);
    const surface = top ?? document.body;
    const scroller = [surface, ...surface.querySelectorAll("*")]
      .filter((element) => {
        const { overflowY } = getComputedStyle(element);
        const box = element.getBoundingClientRect();
        return (
          (overflowY === "auto" || overflowY === "scroll") &&
          element.clientHeight > 200 &&
          element.scrollHeight > element.clientHeight + 4 &&
          element.checkVisibility() &&
          !element.closest("[inert]") &&
          box.left >= -1 &&
          box.left < innerWidth - 1
        );
      })
      .sort((a, b) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth)[0];
    if (!scroller) return step === 0;
    const screenful = scroller.clientHeight - 80;
    const last = scroller.scrollHeight - scroller.clientHeight;
    const past = step > 0 && (step - 1) * screenful >= last;
    scroller.scrollTop = past ? 0 : step * screenful;
    return !past;
  }, step);
