/** Text measured the way the browser will draw it, in the font the reply is set in. */
import type { Measure } from "./drawing";

const FULL_WIDTH = /[\u2e80-\u9fff\uac00-\ud7a3\uf900-\ufaff\uff00-\uffef]/u;
/** By rule, where no canvas can measure: a test's window, and a browser that refuses one. */
export const measureByRule: Measure = (text, size, weight) => {
  let width = 0;
  for (const char of text) width += FULL_WIDTH.test(char) ? size : size * (weight > 500 ? 0.6 : 0.56);
  return width;
};

let context: CanvasRenderingContext2D | null | undefined;

export function measureIn(family: string): Measure {
  // A canvas per figure would be a canvas per reply; one serves them all.
  context ??=
    typeof CanvasRenderingContext2D === "undefined" ? null : document.createElement("canvas").getContext("2d");
  const ruler = context;
  if (!ruler) return measureByRule;
  const known = new Map<string, number>();
  return (text, size, weight) => {
    const key = `${size} ${weight} ${text}`;
    let width = known.get(key);
    if (width === undefined) {
      ruler.font = `${weight} ${size}px ${family}`;
      width = ruler.measureText(text).width;
      known.set(key, width);
    }
    return width;
  };
}
