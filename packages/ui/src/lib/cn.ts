import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/**
 * tailwind-merge only knows Tailwind's stock scales, so the design-system
 * utilities from `apps/web/src/index.css` need registering:
 *
 * - `text-eyebrow` / `text-caption` / `text-label` would be classified as text *colors* and
 *   silently dropped whenever a `text-fg-*` class appears in the same call.
 * - `leading-body` would not be recognised as a line height at all, so a
 *   caller's `leading-*` could never replace it and both reached the DOM, the stylesheet's order picking the winner.
 *
 * - The corner radii (`rounded-fine` / `-mark` / `-control` / `-surface`,
 *   from `radius.css`) are not t-shirt sizes, so without registering them a
 *   caller's `rounded-*` could never replace a component's.
 * - `focus-ring` and `focus-ring-inset` (`focus-ring.css`) replace each other.
 *
 * The line-height token gets its own group rather than joining `leading`:
 * tailwind-merge lets a later font size (`text-sm`) drop a stock `leading-*`,
 * which would strip the token from every Body given a size. In
 * Tailwind v4's CSS a bare size never overrides an explicit line height, so
 * only another line height may replace the token.
 */
const twMerge = extendTailwindMerge<"leading-token" | "focus-ring">({
  extend: {
    theme: {
      radius: ["fine", "mark", "control", "surface"],
    },
    classGroups: {
      "font-size": ["text-eyebrow", "text-caption", "text-label"],
      "leading-token": ["leading-body"],
      "focus-ring": ["focus-ring", "focus-ring-inset"],
    },
    conflictingClassGroups: {
      leading: ["leading-token"],
      "leading-token": ["leading"],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
