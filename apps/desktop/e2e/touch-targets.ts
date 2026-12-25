/**
 * What a finger can hit: every control on a phone takes touches over the 44px
 * both platforms ask for, however small it is drawn. The room around a small
 * one is its `touch-target` (packages/ui/src/touch-target.css), which a style
 * or a neighbour laid over it can take away without a trace on the screen.
 */
import { expect as assert } from "bun:test";
import { type App, expect } from "@ahpx/understudy";

/**
 * The least a control may take: 44px of height, a pixel less for the rounding
 * of positions. Icons in a full row stand a little closer (a chapter's fold
 * arrow at the edge of the list has 36px), which their height makes up for.
 */
const LEAST = { width: 36, height: 43 };

/** Every control on the screen that takes touches over less than `LEAST`, with what it does take. */
export function smallControls(app: App): Promise<{ controls: number; small: string[] }> {
  return app.evaluate((least) => {
    // A field takes touches through the label around it, a link in a sentence has the line's height.
    const CONTROL = "button, a[href]:not(p a, footer a), [role=menuitem], [role=switch], [role=option], [role=tab]";
    /** Whether the whole reach of a control in the middle of `x`, `y` is on show, not cut off by the edge of what scrolls. */
    const onShow = (control: Element, y: number) => {
      for (let parent = control.parentElement; parent; parent = parent.parentElement) {
        if (getComputedStyle(parent).overflowY === "visible") continue;
        const { top, bottom } = parent.getBoundingClientRect();
        if (y - 22 < top || y + 22 > bottom) return false;
      }
      return y >= 22 && y <= window.innerHeight - 22;
    };
    /** How far from the middle of `control` a touch still lands on it, up to 40px. */
    const reach = (control: Element, x: number, y: number, dx: number, dy: number) => {
      let distance = 0;
      while (distance < 40) {
        const hit = document.elementFromPoint(x + dx * (distance + 1), y + dy * (distance + 1));
        if (!hit || !control.contains(hit)) break;
        distance += 1;
      }
      return distance;
    };
    const found = [...document.querySelectorAll(CONTROL)].flatMap((control) => {
      if (control.closest("[inert]")) return [];
      if (!control.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return [];
      const box = control.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      if (box.width === 0 || !onShow(control, y) || !control.contains(document.elementFromPoint(x, y))) return [];
      const width = reach(control, x, y, 1, 0) + reach(control, x, y, -1, 0) + 1;
      const height = reach(control, x, y, 0, 1) + reach(control, x, y, 0, -1) + 1;
      return [{ name: control.getAttribute("aria-label") ?? (control as HTMLElement).innerText, width, height }];
    });
    return {
      controls: found.length,
      small: found
        .filter(({ width, height }) => width < least.width || height < least.height)
        .map(({ name, width, height }) => `${name.replace(/\s+/g, " ").slice(0, 40)}: ${width}×${height}`),
    };
  }, LEAST);
}

/** Checks every control on the screen as it stands, once what is moving has come to rest. */
export async function expectFingerSizedControls(app: App, screen: string): Promise<void> {
  await expect(async () => {
    const { controls, small } = await smallControls(app);
    assert(controls).toBeGreaterThan(0);
    assert(small.map((control) => `${screen}: ${control}`)).toEqual([]);
  }).toPass();
}

/**
 * Checks that room for a finger did not pull a choice apart: the line that
 * marks a chosen word stands right under it, not at the end of its touch area.
 */
export async function expectUnderlinedWords(app: App, screen: string): Promise<void> {
  const { chosen, loose } = await app.evaluate(() => {
    let chosen = 0;
    const loose: string[] = [];
    for (const element of document.querySelectorAll("fieldset [aria-pressed=true], fieldset [aria-pressed=true] *")) {
      const line = getComputedStyle(element, "::after");
      if (element.closest("[inert]") || line.height !== "1px" || element.getBoundingClientRect().height === 0) continue;
      const words = document.createRange();
      words.selectNodeContents(element);
      chosen += 1;
      const gap = element.getBoundingClientRect().bottom - words.getBoundingClientRect().bottom;
      if (gap > 8) loose.push(`${element.textContent}: ${gap}px`);
    }
    return { chosen, loose };
  });
  assert(chosen).toBeGreaterThan(0);
  assert(loose.map((choice) => `${screen}: ${choice}`)).toEqual([]);
}

/** Checks that a toolbar is one row within the screen, with none of its buttons wrapped under the others. */
export async function expectOneRow(app: App, toolbar: string): Promise<void> {
  await expect(async () => {
    const row = await app.getByRole("toolbar", { name: toolbar }).evaluate((bar) => {
      const boxes = [...bar.querySelectorAll("button")].map((button) => button.getBoundingClientRect());
      return {
        middles: new Set(boxes.map((box) => Math.round(box.top + box.height / 2))).size,
        outside: boxes.filter((box) => box.left < 0 || box.right > window.innerWidth).length,
      };
    });
    assert(row).toEqual({ middles: 1, outside: 0 });
  }).toPass();
}
