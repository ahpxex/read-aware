/**
 * What makes a screen look careless, measured rather than looked at: words
 * that lie over each other, break in two or are cut off, a line used where
 * there was room beside, things that nearly line up. Each rule names what it
 * saw and where; what a screen does on purpose is said at the call.
 *
 * Only what shows is measured, so a page that scrolls is measured again at
 * every screenful of it. The book's own page, in its frame, is the publisher's.
 */
import { type App } from "@ahpx/understudy";

export type LayoutFault = {
  rule:
    | "overlap"
    | "broken-word"
    | "wrapped-label"
    | "cut"
    | "spilled"
    | "clipped"
    | "needless-wrap"
    | "tight"
    | "margin"
    | "leading"
    | "uneven-choices"
    | "near-edge"
    | "off-centre"
    | "sideways"
    | "off-screen"
    | "touches-border";
  /** The words it is about. */
  text: string;
  detail: string;
  /** Where on the screen, in CSS pixels: left, top, width, height. */
  at: [number, number, number, number];
};

/**
 * Every fault in what the screen shows now. `content` is what the reader and
 * the books brought (a title, an author), which a line may cut short: only the
 * app's own words have to fit.
 */
export function layoutFaults(app: App, content: readonly string[] = []): Promise<LayoutFault[]> {
  return app.evaluate((content: readonly string[]): LayoutFault[] => {
    type Fault = LayoutFault;
    type Box = { left: number; top: number; right: number; bottom: number };
    type Words = { node: Text; element: Element; text: string; size: number; lines: Box[]; letters: Box[] };

    const faults: Fault[] = [];
    const round = (value: number) => Math.round(value * 10) / 10;
    const say = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 60);
    const add = (rule: Fault["rule"], text: string, detail: string, box: Box) =>
      faults.push({
        rule,
        text: say(text),
        detail,
        at: [round(box.left), round(box.top), round(box.right - box.left), round(box.bottom - box.top)],
      });
    const seen = (element: Element) =>
      !element.closest("[inert], script, style, noscript, .sr-only, [data-ra-page-edges], [role=img]") &&
      element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const scrolls = (style: CSSStyleDeclaration, axis: "overflowX" | "overflowY") =>
      style[axis] === "auto" || style[axis] === "scroll";

    /** The part of the screen an element can show in: the screen less what its ancestors cut away. */
    const clips = new Map<Element, Box>();
    const clipOf = (element: Element): Box => {
      const known = clips.get(element);
      if (known) return known;
      const parent = element.parentElement;
      const outer = parent ? clipOf(parent) : { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
      const style = getComputedStyle(element);
      let box = outer;
      if (style.overflowX !== "visible" || style.overflowY !== "visible") {
        const own = element.getBoundingClientRect();
        box = {
          left: Math.max(outer.left, own.left),
          top: Math.max(outer.top, own.top),
          right: Math.min(outer.right, own.right),
          bottom: Math.min(outer.bottom, own.bottom),
        };
      }
      clips.set(element, box);
      return box;
    };
    const inside = (box: Box, clip: Box, slack = 1) =>
      box.left >= clip.left - slack &&
      box.right <= clip.right + slack &&
      box.top >= clip.top - slack &&
      box.bottom <= clip.bottom + slack;
    /** Whether nothing lies over the middle of a box but what belongs to the element. */
    const onTop = (element: Element, box: Box) => {
      const x = Math.min(Math.max((box.left + box.right) / 2, 1), innerWidth - 1);
      const y = (box.top + box.bottom) / 2;
      const hit = document.elementFromPoint(x, y);
      if (!hit) return false;
      return element.contains(hit) || hit.contains(element) || hit.closest("label, button, a") !== null
        ? element.contains(hit) || hit.contains(element) || hit.parentElement === element.parentElement
        : false;
    };

    // The words on the screen, line by line.
    const words: Words[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      const element = node.parentElement;
      if (!element || !node.data.trim() || !seen(element)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const clip = clipOf(element);
      const size = Number.parseFloat(getComputedStyle(element).fontSize);
      const lines: Box[] = [];
      for (const rect of range.getClientRects()) {
        if (rect.width < 1) continue;
        const last = lines.at(-1);
        if (last && Math.abs(last.top - rect.top) < size / 2) {
          last.left = Math.min(last.left, rect.left);
          last.right = Math.max(last.right, rect.right);
        } else lines.push({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
      }
      // The letters themselves, without the room a font keeps over and under them.
      const letters = lines.map((line) => {
        const middle = (line.top + line.bottom) / 2;
        return { left: line.left, right: line.right, top: middle - size * 0.36, bottom: middle + size * 0.36 };
      });
      const showing = letters.filter(
        (line) => line.bottom > clip.top && line.top < clip.bottom && line.right > clip.left && line.left < clip.right,
      );
      if (showing.length === 0 || !onTop(element, showing[0]!)) continue;
      words.push({ node, element, text: node.data, size, lines, letters });
    }

    /**
     * How far two texts side by side in a line may share room: Chinese and
     * Japanese marks are as wide as a letter and half empty, and of two next to
     * each other, as in `》。`, one gives its empty half away.
     */
    const givenAway = (a: Words, b: Words) =>
      (/[，。、；：！？）》』」]\s*$/u.test(a.text) && /^\s*[，。、；：！？）》』」（《『「]/u.test(b.text)) ||
      (/[（《『「]\s*$/u.test(a.text) && /^\s*[（《『「]/u.test(b.text))
        ? Math.min(a.size, b.size) / 2
        : 0;

    /** Whether one of the two is a word of the other's sentence, as a link in it is: the space between them is the sentence's. */
    const oneSentence = (a: Element, b: Element) =>
      (a.contains(b) && getComputedStyle(b).display.startsWith("inline")) ||
      (b.contains(a) && getComputedStyle(a).display.startsWith("inline"));

    // Two words in one place.
    for (let i = 0; i < words.length; i++) {
      for (let j = i + 1; j < words.length; j++) {
        const [a, b] = [words[i]!, words[j]!];
        for (const p of a.letters) {
          for (const q of b.letters) {
            const x = Math.min(p.right, q.right) - Math.max(p.left, q.left);
            const y = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
            const clip = clipOf(a.element);
            if (
              x > 1 + (p.left < q.left ? givenAway(a, b) : givenAway(b, a)) &&
              y > 2 &&
              inside(p, clip, 4) &&
              inside(q, clipOf(b.element), 4)
            )
              add("overlap", `${say(a.text)} | ${say(b.text)}`, `${round(x)}×${round(y)}px`, p);
            else if (
              y > 4 &&
              x > -3 &&
              x <= 1 &&
              a.element !== b.element &&
              // A list open over the page covers the words under it wherever they end.
              a.element.closest("[role=listbox], [role=menu]") === b.element.closest("[role=listbox], [role=menu]") &&
              !oneSentence(a.element, b.element) &&
              !a.element.closest("p, li, h1, h2, h3, label, button, a")?.contains(b.element) &&
              !/^[\s·,.:;–—、。，）」-]|^$/.test(b.text) &&
              !/[\s·(]$/.test(a.text)
            )
              add("tight", `${say(a.text)} | ${say(b.text)}`, `${round(-x)}px between two texts`, p);
          }
        }
      }
    }

    /** Whether an element shows as a box of its own: a line around it, or a colour with round corners. */
    const isBox = (own: CSSStyleDeclaration) =>
      (Number.parseFloat(own.borderLeftWidth) > 0 &&
        own.borderLeftStyle !== "none" &&
        !/^rgba.*, 0\)/.test(own.borderLeftColor)) ||
      (own.backgroundColor !== "rgba(0, 0, 0, 0)" && Number.parseFloat(own.borderRadius) > 0);
    const controlOf = (element: Element) =>
      element.closest("button, a[href], [role=tab], [role=menuitem], [role=option]");
    for (const { node, element, text, size, lines } of words) {
      const style = getComputedStyle(element);
      const trimmed = text.trim();

      // A word that starts on one line and ends on the next.
      if (lines.length > 1) {
        for (const match of text.matchAll(/[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Hangul}\d’']{2,}/gu)) {
          const range = document.createRange();
          range.setStart(node, match.index);
          range.setEnd(node, match.index + match[0].length);
          const tops = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)));
          if (tops.size > 1) add("broken-word", match[0], `in “${say(text)}”`, range.getBoundingClientRect());
        }
        // A label or a name of a word or two over two lines, but for a link in a sentence.
        const control = controlOf(element);
        const inSentence = !!control && getComputedStyle(control).display === "inline";
        const wide = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(trimmed) ? 10 : 22;
        const whole = (control ?? element).textContent?.trim() ?? "";
        if (trimmed.length <= wide && whole.length <= wide * 2 && !inSentence)
          add(
            "wrapped-label",
            trimmed,
            `${lines.length} lines of ${size}px${control ? " in a control" : ""}`,
            lines[0]!,
          );
        // More lines than the button that holds them has room for.
        if (control?.matches("button")) {
          const box = control.getBoundingClientRect();
          const over = lines.at(-1)!.bottom - lines[0]!.top - box.height;
          if (over > -4) add("spilled", trimmed, `${lines.length} lines in ${round(box.height)}px`, lines[0]!);
        }
        // The room between the lines of one text.
        const gap = (lines[1]!.top + lines[1]!.bottom - lines[0]!.top - lines[0]!.bottom) / 2;
        const ratio = gap / size;
        if ((size < 16 && ratio > 1.76) || ratio < (size < 24 ? 1.2 : 0.95))
          add("leading", trimmed, `${round(gap)}px lines of ${size}px`, lines[0]!);
      }

      // Words cut off, with the dots that say so or without.
      const rect = lines[0]!;
      for (let box: Element | null = element; box && box !== document.body; box = box.parentElement) {
        const own = getComputedStyle(box);
        if (own.overflowX === "visible" && own.overflowY === "visible") continue;
        const edge = box.getBoundingClientRect();
        const lost = Math.max(...lines.map((line) => line.right)) - edge.right;
        const lostBefore = edge.left - Math.min(...lines.map((line) => line.left));
        if (box === element || own.textOverflow === "ellipsis" || own.webkitLineClamp !== "none") {
          const clamped = own.webkitLineClamp !== "none" && box.scrollHeight > box.clientHeight + 2;
          const theirs = content.some((words) => trimmed.includes(words) || words.includes(trimmed));
          // A row of a list says the most it can of what it leads to, a closed field of what is chosen in it.
          const summary =
            (element.closest("li, [role=option], [role=listitem]") !== null && size < 14) ||
            element.closest("[role=combobox]") !== null;
          if (((box.scrollWidth > box.clientWidth + 1 && lost > 0) || clamped) && !theirs && !summary)
            add("cut", trimmed, clamped ? `after ${own.webkitLineClamp} lines` : `${round(lost)}px lost`, rect);
          break;
        }
        if (!scrolls(own, "overflowX") && Math.max(lost, lostBefore) > 1.5) {
          add("clipped", trimmed, `${round(Math.max(lost, lostBefore))}px past an edge that hides it`, rect);
          break;
        }
        if (scrolls(own, "overflowX") || scrolls(own, "overflowY")) break;
      }

      // Words against the line or the colour that holds them.
      for (let box: Element | null = element, depth = 0; box && depth < 4; box = box.parentElement, depth++) {
        const own = getComputedStyle(box);
        if (!isBox(own)) continue;
        const edge = box.getBoundingClientRect();
        if (edge.width < 24 || edge.width > innerWidth - 2 || own.display === "inline") break;
        const near = Math.min(rect.left - edge.left, edge.right - Math.max(...lines.map((line) => line.right)));
        if (near < 4 && near > -2 && box.textContent!.trim().length > 2)
          add("touches-border", trimmed, `${round(near)}px from its box`, rect);
        break;
      }
      if (style.position === "fixed") continue;
    }

    // Controls: what stands beside them, and whether all of them is on the screen.
    const CONTROL =
      "button, a[href], input:not([type=hidden]), [role=switch], [role=slider], [role=combobox], textarea";
    const controls = [...document.querySelectorAll(CONTROL)].filter((control) => {
      if (!seen(control) || control.closest("p")) return false;
      const box = control.getBoundingClientRect();
      return box.width > 1 && box.height > 1 && onTop(control, box) && inside(box, clipOf(control), 2);
    });
    for (const control of controls) {
      const box = control.getBoundingClientRect();
      const name = control.getAttribute("aria-label") ?? (control.textContent || control.tagName);
      if (box.left < -1 || box.right > innerWidth + 1)
        add("off-screen", name, `${round(box.right - innerWidth)}px`, box);
      const own = getComputedStyle(control);
      const drawn =
        control.matches("[role=switch]") || own.borderTopWidth !== "0px" || !!control.querySelector(":scope > svg");
      if (!drawn) continue;
      const ink = control.querySelector(":scope > svg")?.getBoundingClientRect() ?? box;
      for (const { element, text, letters } of words) {
        if (control.contains(element) || element.contains(control)) continue;
        for (const line of letters) {
          if (Math.min(line.bottom, ink.bottom) - Math.max(line.top, ink.top) < 4) continue;
          const gap =
            line.right <= ink.left + 1
              ? ink.left - line.right
              : line.left >= ink.right - 1
                ? line.left - ink.right
                : -1;
          if (gap >= -1 && gap < 6 && (line.right <= ink.left + 1 || line.left >= ink.right - 1))
            add("tight", `${say(text)} | ${say(name)}`, `${round(gap)}px between a text and a control`, line);
        }
      }
    }

    // A second line where the first had room.
    for (const row of document.querySelectorAll("div, header, section, li, fieldset")) {
      const style = getComputedStyle(row);
      if (!style.display.includes("flex") || style.flexWrap !== "wrap" || !seen(row)) continue;
      const box = row.getBoundingClientRect();
      if (box.bottom < 0 || box.top > innerHeight || box.width === 0) continue;
      const parts = [...row.children].filter((part) => seen(part) && part.getBoundingClientRect().width > 0);
      if (parts.length < 2) continue;
      const gap = Number.parseFloat(style.columnGap) || 0;
      const room = row.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
      /** The width of what a part holds, on one line. */
      const need = (part: Element) => {
        const range = document.createRange();
        range.selectNodeContents(part);
        const rects = [...range.getClientRects()].filter((r) => r.width > 0);
        const own = part.getBoundingClientRect();
        if (rects.length === 0) return own.width;
        if (new Set(rects.map((r) => Math.round(r.top / 8))).size > 3) return Number.POSITIVE_INFINITY;
        const paddings = getComputedStyle(part);
        const extra = part.matches("button, a, input") ? own.width : 0;
        return Math.max(
          extra,
          Math.max(...rects.map((r) => r.right)) -
            Math.min(...rects.map((r) => r.left)) +
            Number.parseFloat(paddings.paddingLeft) +
            Number.parseFloat(paddings.paddingRight),
        );
      };
      const tops = parts.map((part) => part.getBoundingClientRect());
      for (let i = 1; i < parts.length; i++) {
        if (tops[i]!.top < tops[i - 1]!.bottom - 2) continue;
        let from = i - 1;
        while (from > 0 && tops[from]!.top < tops[from - 1]!.bottom - 2) from--;
        const line = parts.slice(from, i + 1).reduce((sum, part) => sum + need(part) + gap, -gap);
        if (line <= room - 16)
          add(
            "needless-wrap",
            `${say(parts[i - 1]!.textContent ?? "")} | ${say(parts[i]!.textContent ?? "")}`,
            `${round(line)}px on ${round(room)}px`,
            box,
          );
      }
    }

    // One choice of a row drawn unlike the others.
    for (const group of document.querySelectorAll(
      "fieldset, [role=tablist], [role=radiogroup], [role=listbox], [role=menu], [role=group], nav",
    )) {
      if (!seen(group)) continue;
      const choices = [...group.querySelectorAll("button, [role=option], [role=menuitem], [role=tab]")].filter(
        (choice) => seen(choice) && choice.textContent!.trim() && choice.getBoundingClientRect().width > 0,
      );
      // Results are as they come: a book with a cover beside one without.
      if (choices.length < 2 || group.querySelector("img")) continue;
      const leading = choices.map((choice) => {
        const first = choice.querySelector("svg, img");
        const range = document.createRange();
        range.selectNodeContents(choice);
        return !!first && first.getBoundingClientRect().left <= range.getBoundingClientRect().left + 2;
      });
      const withIcon = leading.filter(Boolean).length;
      if (withIcon > 0 && withIcon < choices.length)
        add(
          "uneven-choices",
          choices.map((choice) => say(choice.textContent!)).join(" / "),
          `${withIcon} of ${choices.length} with an icon`,
          group.getBoundingClientRect(),
        );
    }

    /** One of several choices of one width, whose names stand in the middle of their shares of the row. */
    const share = (control: Element | null) => {
      const widths = [...(control?.parentElement?.children ?? [])].map((each) => each.getBoundingClientRect().width);
      return !!control?.matches("button") && widths.length > 1 && Math.max(...widths) - Math.min(...widths) < 1;
    };

    /** In a table wider than the page, whose columns stand where it is scrolled to. */
    const inWideTable = (element: Element) => {
      for (let box: Element | null = element; box; box = box.parentElement)
        if (scrolls(getComputedStyle(box), "overflowX") && box.scrollWidth > box.clientWidth + 1) return true;
      return false;
    };

    // What nearly lines up: words that start a few pixels off the edge most lines of the surface share.
    const surface = [...document.querySelectorAll("[role=dialog], dialog[open]")].filter(seen).at(-1) ?? document.body;
    const starts = words
      .filter(
        ({ element }) =>
          surface.contains(element) && !element.closest("[role=listbox], [role=menu], [role=toolbar], nav, svg"),
      )
      .filter(({ element }) => {
        // Words in a box of their own keep its margin, not the page's.
        for (let box: Element | null = element; box && box !== surface; box = box.parentElement)
          if (isBox(getComputedStyle(box))) return false;
        return !inWideTable(element);
      })
      .flatMap(({ element, text, letters }) => letters.slice(0, 1).map((line) => ({ element, text, line })))
      .filter(
        ({ line }) =>
          !words.some((other) =>
            other.letters.some(
              // Touching too: the quotation mark before a link that begins a line.
              (q) => q.right < line.left + 0.5 && Math.min(q.bottom, line.bottom) - Math.max(q.top, line.top) > 4,
            ),
          ),
      );
    const tally = new Map<number, number>();
    for (const { line } of starts) tally.set(Math.round(line.left), (tally.get(Math.round(line.left)) ?? 0) + 1);
    const [edge, many] = [...tally].sort((a, b) => b[1] - a[1])[0] ?? [0, 0];
    if (many >= 2) {
      for (const { element, text, line } of starts) {
        if (share(element.closest("button"))) continue;
        const off = line.left - edge;
        if (Math.abs(off) > 1.5 && Math.abs(off) < 12)
          add("near-edge", text, `${round(off)}px off the edge at ${edge}`, line);
      }
    }

    // Pictures and icons that nearly line up: a cover, the icon of a button, at either end of a row.
    const pageEnds = surface === document.body ? innerWidth : surface.getBoundingClientRect().right;
    const pageStarts = surface === document.body ? 0 : surface.getBoundingClientRect().left;
    const farEdge = pageEnds - (edge - pageStarts);
    const held = (element: Element) => {
      for (let box = element.parentElement; box && box !== surface; box = box.parentElement)
        if (isBox(getComputedStyle(box))) return true;
      return false;
    };
    /** The shapes of an icon, without the room its square keeps around them. */
    const ink = (picture: Element): Box => {
      const shapes = [...picture.querySelectorAll("path, circle, rect, line, polyline, polygon")]
        .map((shape) => shape.getBoundingClientRect())
        .filter((box) => box.width + box.height > 0);
      if (shapes.length === 0) return picture.getBoundingClientRect();
      return {
        left: Math.min(...shapes.map((box) => box.left)),
        top: Math.min(...shapes.map((box) => box.top)),
        right: Math.max(...shapes.map((box) => box.right)),
        bottom: Math.max(...shapes.map((box) => box.bottom)),
      };
    };
    const pictures = [...surface.querySelectorAll("svg, img, [role=img]")]
      .filter((picture) => {
        const parent = picture.parentElement!;
        if (parent.closest("svg, [role=img], [role=toolbar], [role=menu], [role=listbox], nav, iframe")) return false;
        if (!parent.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
        const box = picture.getBoundingClientRect();
        return box.width > 8 && box.width < innerWidth / 2 && !held(picture) && inside(box, clipOf(parent), 2);
      })
      .map((picture) => ({ picture, box: ink(picture) }));
    const besides = (box: Box, side: "left" | "right") =>
      [...pictures.map((other) => other.box as Box), ...words.flatMap(({ letters }) => letters)].some(
        (other) =>
          Math.min(other.bottom, box.bottom) - Math.max(other.top, box.top) > 4 &&
          (side === "left" ? other.right <= box.left : other.left >= box.right),
      );
    if (many >= 2) {
      for (const { picture, box } of pictures) {
        const name = picture.closest("button, a, li")?.getAttribute("aria-label") ?? picture.getAttribute("aria-label");
        const what = name ?? picture.closest("button, a, li")?.textContent ?? picture.tagName;
        // Lined up when either its shape or the square it is drawn in is.
        const square = picture.getBoundingClientRect();
        const nearer = (a: number, b: number) => (Math.abs(a) < Math.abs(b) ? a : b);
        const before = nearer(box.left - edge, square.left - edge);
        const after = nearer(farEdge - box.right, farEdge - square.right);
        if (Math.abs(before) > 2.9 && Math.abs(before) < 12 && !besides(box, "left"))
          add("near-edge", what, `a picture ${round(before)}px off the edge at ${edge}`, box);
        // The far edge mirrors the near one, unless the lines start beside something, such as a cover.
        if (edge - pageStarts <= 32 && Math.abs(after) > 2.9 && Math.abs(after) < 12 && !besides(box, "right"))
          add("near-edge", what, `a picture ${round(after)}px before the far edge at ${farEdge}`, box);
      }
    }

    // A button drawn as words alone, at the far end of a row: the words end where the page does, not its unseen box.
    const sides = surface === document.body ? { left: 0, right: innerWidth } : surface.getBoundingClientRect();
    const far = sides.right - (edge - sides.left);
    for (const control of controls) {
      if (!surface.contains(control) || !control.textContent!.trim() || !control.matches("button")) continue;
      if (share(control) || inWideTable(control)) continue;
      const own = getComputedStyle(control);
      const drawn = Number.parseFloat(own.borderRightWidth) > 0 || own.backgroundColor !== "rgba(0, 0, 0, 0)";
      // The answers of a dialog over the page stand together at its foot, drawn and undrawn.
      if (drawn || sides.right - sides.left < innerWidth - 2 || control.closest("[role=toolbar], nav, [role=menu]"))
        continue;
      const range = document.createRange();
      range.selectNodeContents(control);
      const [end, box] = [range.getBoundingClientRect().right, control.getBoundingClientRect()];
      // A row reaches as far as its line does and only starts with words.
      if (Math.abs(range.getBoundingClientRect().left - box.left - (box.right - end)) > 2) continue;
      if (
        Math.abs(box.right - far) < 1.5 &&
        box.right - end > 4 &&
        box.right - end < 24 &&
        box.width < innerWidth * 0.6
      )
        add("near-edge", control.textContent!, `ends ${round(box.right - end)}px before the page does`, box);
    }

    // The middle of a line of words against the control it shares a row with.
    for (const row of document.querySelectorAll("div, header, li, label, button, span")) {
      const style = getComputedStyle(row);
      if (
        !style.display.includes("flex") ||
        style.flexDirection !== "row" ||
        style.alignItems !== "center" ||
        !seen(row)
      )
        continue;
      const parts = [...row.children].filter((part) => seen(part));
      const marks = parts.filter(
        (part) =>
          part.matches("svg, button, [role=switch]") &&
          !part.textContent!.trim() &&
          part.getBoundingClientRect().width > 0,
      );
      for (const { element, text, lines } of words) {
        if (
          lines.length !== 1 ||
          !parts.some((part) => part.contains(element) && part.textContent!.trim() === text.trim())
        )
          continue;
        for (const mark of marks) {
          if (mark.contains(element)) continue;
          const ink = (mark.querySelector("svg") ?? mark).getBoundingClientRect();
          const off = (lines[0]!.top + lines[0]!.bottom - ink.top - ink.bottom) / 2;
          if (Math.abs(off) > 1.6 && Math.abs(off) < 9)
            add(
              "off-centre",
              text,
              `${round(off)}px from ${say(mark.getAttribute("aria-label") ?? mark.tagName)}`,
              lines[0]!,
            );
        }
      }
    }

    // A box that opened over the page, against the margins of the screen.
    for (const popup of document.querySelectorAll(
      "[role=listbox], [role=menu], [role=dialog], [role=toolbar], [role=status], [role=alert]",
    )) {
      if (!seen(popup)) continue;
      // A list scrolls inside the box that is drawn around it.
      let drawn: Element | null = popup;
      for (let up = 0; drawn && up < 3 && !isBox(getComputedStyle(drawn)); up++) drawn = drawn.parentElement;
      const box = (drawn && isBox(getComputedStyle(drawn)) ? drawn : popup).getBoundingClientRect();
      if (box.width === 0 || box.width >= innerWidth - 2 || box.bottom < 0 || box.top > innerHeight) continue;
      const [left, right] = [box.left, innerWidth - box.right];
      if (
        Math.min(left, right) < 7.5 ||
        (!popup.matches("[role=toolbar], [role=menu]") && box.width > innerWidth * 0.7 && Math.abs(left - right) > 3)
      )
        add(
          "margin",
          popup.getAttribute("aria-label") ?? popup.textContent ?? "",
          `${round(left)}px left, ${round(right)}px right`,
          box,
        );
    }

    // A page that also moves sideways.
    for (const element of document.querySelectorAll("*")) {
      if (element.scrollWidth <= element.clientWidth + 1 || element.clientWidth < innerWidth * 0.6 || !seen(element))
        continue;
      const style = getComputedStyle(element);
      // A chart may; it is a page that moves both ways.
      if (scrolls(style, "overflowX") && scrolls(style, "overflowY") && element.scrollHeight > element.clientHeight + 1)
        add(
          "sideways",
          element.getAttribute("aria-label") ?? element.className.toString(),
          `+${element.scrollWidth - element.clientWidth}px`,
          element.getBoundingClientRect(),
        );
    }

    const known = new Set<string>();
    return faults.filter(({ rule, text, detail }) => {
      const key = `${rule}|${text}|${detail}`;
      return !known.has(key) && !!known.add(key);
    });
  }, content);
}
