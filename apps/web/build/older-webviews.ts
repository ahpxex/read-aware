import oklabFunction from "@csstools/postcss-oklab-function";
import { list, type AtRule, type Declaration, type Node, type Plugin, type PluginCreator, type Rule } from "postcss";

/**
 * Lets the stylesheet work on the WebViews that reading devices still ship.
 *
 * Android's WebView updates through the Play Store, so a device without it (e-ink
 * readers, big screens and tablets sold in China) keeps the one it was built with:
 * issue #70 came from Android 13 on WebView 101. Tailwind v4 writes for 111, and a
 * browser drops a declaration it cannot parse, so there the palette had no colour,
 * switches did not move and centred elements sat off centre.
 *
 * - `oklch()` (111) becomes the same colour as `rgb()`.
 * - `translate`, `scale` and `rotate` (104) also get an equivalent `transform`,
 *   under `@supports not`, so newer engines never apply both.
 * - `dvh` and its siblings (108) get the plain viewport unit before them.
 * - `var(--x,)` gets a space for its empty fallback. For a registered property,
 *   which all of Tailwind's are, WebView 101 rejects the fallback without one, and
 *   with it the focus rings, backdrop blur and tabular figures composed that way.
 *
 * `color-mix()` needs nothing: Tailwind writes a fallback for it.
 */
export function olderWebViews(): (Plugin | ReturnType<typeof oklabFunction>)[] {
  return [oklabFunction({ preserve: false }), individualTransforms(), viewportUnits(), emptyFallbacks()];
}

const NO_INDIVIDUAL_TRANSFORMS = "not (translate: none)";
const PARTS = ["translate", "rotate", "scale"] as const;
type Part = (typeof PARTS)[number];

/** An element may take each part from a different class, so each has its own property. */
const partProperty = (part: Part) => `--ra-older-${part}`;

const individualTransforms: PluginCreator<never> = () => ({
  postcssPlugin: "readaware-individual-transforms",
  OnceExit(root, { AtRule, Rule, Declaration }) {
    const fallbacks: { rule: Rule; declarations: Declaration[] }[] = [];
    root.walkRules((rule) => {
      // A nested rule needs an engine (112) that has all of this already; builds are flat.
      if (isNested(rule)) return;
      const declarations: Declaration[] = [];
      let moves = false;
      rule.each((node) => {
        if (node.type !== "decl") return;
        const { prop, value, important } = node;
        if (isPart(prop)) {
          moves = true;
          declarations.push(
            new Declaration({ prop: partProperty(prop), value: transformFunction(prop, value), important }),
          );
        } else if (prop === "transition-property" || prop === "transition") {
          const animated = list
            .comma(value)
            .map((entry) => entry.replace(/^(translate|rotate|scale)(?=\s|$)/, "transform"));
          const next = Array.from(new Set(animated)).join(", ");
          if (next !== list.comma(value).join(", "))
            declarations.push(new Declaration({ prop, value: next, important }));
        }
      });
      if (moves) {
        const value = PARTS.map((part) => `var(${partProperty(part)}, )`).join(" ");
        declarations.push(new Declaration({ prop: "transform", value }));
      }
      if (declarations.length > 0) fallbacks.push({ rule, declarations });
    });
    if (fallbacks.length === 0) return;

    for (const { rule, declarations } of fallbacks) {
      const supports = new AtRule({ name: "supports", params: NO_INDIVIDUAL_TRANSFORMS, source: rule.source });
      supports.append(new Rule({ selectors: rule.selectors, nodes: declarations, source: rule.source }));
      rule.after(supports);
    }
    // Not inherited: a child that only scales must not repeat its parent's move.
    for (const part of PARTS) {
      const property = new AtRule({ name: "property", params: partProperty(part) });
      property.append(
        new Declaration({ prop: "syntax", value: '"*"' }),
        new Declaration({ prop: "inherits", value: "false" }),
      );
      root.append(property);
    }
  },
});
individualTransforms.postcss = true;

function isPart(property: string): property is Part {
  return (PARTS as readonly string[]).includes(property);
}

function isNested(rule: Rule): boolean {
  for (let node: Node | undefined = rule.parent; node; node = node.parent) {
    if (node.type === "rule" || (node.type === "atrule" && (node as AtRule).name === "keyframes")) return true;
  }
  return false;
}

/** `translate: 1px 2px` separates by spaces what `transform: translate(1px, 2px)` separates by commas. */
function transformFunction(part: Part, value: string): string {
  if (value === "none") return " ";
  return `${part}(${list.space(value).join(", ")})`;
}

const viewportUnits: PluginCreator<never> = () => ({
  postcssPlugin: "readaware-viewport-units",
  Declaration(declaration) {
    const value = declaration.value.replace(/(\d)[dsl](v(?:h|w|min|max))\b/g, "$1$2");
    if (value === declaration.value) return;
    const previous = declaration.prev();
    if (previous?.type === "decl" && previous.prop === declaration.prop) return;
    declaration.cloneBefore({ value });
  },
});
viewportUnits.postcss = true;

const emptyFallbacks: PluginCreator<never> = () => ({
  postcssPlugin: "readaware-empty-fallbacks",
  Declaration(declaration) {
    if (declaration.value.includes(",)")) declaration.value = declaration.value.replace(/(var\(--[\w-]+,)\)/g, "$1 )");
  },
});
emptyFallbacks.postcss = true;
