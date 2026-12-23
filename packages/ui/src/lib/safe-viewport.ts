export type ViewportBounds = { top: number; right: number; bottom: number; left: number };

/**
 * The window's safe-area insets in px: what the status bar, a display cutout,
 * the home indicator and the navigation bar cover of an edge-to-edge window.
 * The app states them as `--ra-safe-*` on the document root; without them
 * (desktop, browsers, Storybook) they are zero. Read from the root, because a
 * container that has already cleared an inset sets it to zero for its content.
 */
export function safeAreaInsets(): ViewportBounds {
  const style = getComputedStyle(document.documentElement);
  const px = (side: string) => Math.max(0, Number.parseFloat(style.getPropertyValue(`--ra-safe-${side}`)) || 0);
  return { top: px("top"), right: px("right"), bottom: px("bottom"), left: px("left") };
}

/**
 * The part of the window a floating surface may use, in client coordinates:
 * the visual viewport (an on-screen keyboard shrinks it) less the safe-area
 * insets, which are measured from the window's own edges.
 */
export function safeViewport(): ViewportBounds {
  const insets = safeAreaInsets();
  const visual = window.visualViewport;
  const top = visual?.offsetTop ?? 0;
  const left = visual?.offsetLeft ?? 0;
  const bottom = top + (visual?.height ?? window.innerHeight);
  const right = left + (visual?.width ?? document.documentElement.clientWidth);
  return {
    top: Math.max(top, insets.top),
    left: Math.max(left, insets.left),
    bottom: Math.min(bottom, window.innerHeight - insets.bottom),
    right: Math.min(right, window.innerWidth - insets.right),
  };
}
