import { expect, test } from "bun:test";
import { cn } from "@read-aware/ui/cn";

// Body's own merge order: base (with the line-height token), size, caller.
const body = (className: string) => cn("font-sans leading-body text-fg", "text-base", className);

test("a caller's line height replaces the design-system token", () => {
  expect(body("text-sm leading-6")).toBe("font-sans text-fg text-sm leading-6");
  expect(body("leading-relaxed")).toBe("font-sans text-fg text-base leading-relaxed");
  expect(cn("leading-tight", "leading-body")).toBe("leading-body");
});

test("a font size alone keeps the token, as Tailwind v4's CSS does", () => {
  expect(body("")).toBe("font-sans leading-body text-fg text-base");
  expect(body("text-sm text-fg-muted")).toBe("font-sans leading-body text-sm text-fg-muted");
});

test("custom font sizes still merge as sizes, not colors", () => {
  expect(cn("text-caption text-fg-muted")).toBe("text-caption text-fg-muted");
  expect(cn("text-label text-fg-muted")).toBe("text-label text-fg-muted");
  expect(cn("text-sm", "text-eyebrow")).toBe("text-eyebrow");
});
