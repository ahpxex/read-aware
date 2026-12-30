import type { SwatchColors } from "@read-aware/ui";
import type { RegisteredPluginTheme } from "@/features/plugins";

/** `--color-paper` and `--color-fg` of each built-in theme (index.css): a stylesheet only answers for the one in use. */
export const APP_THEME_COLORS: Record<"light" | "dark", SwatchColors> = {
  light: { background: "#f5f5f4", foreground: "#1c1917" },
  dark: { background: "#161311", foreground: "#f5f5f4" },
};

/** An app theme shown as itself: its canvas and its ink, both themes' for the one that follows the system. */
export function appThemeSwatch(theme: "system" | "light" | "dark" | RegisteredPluginTheme): {
  colors: SwatchColors;
  alternate?: SwatchColors;
} {
  if (theme === "system") return { colors: APP_THEME_COLORS.light, alternate: APP_THEME_COLORS.dark };
  if (typeof theme === "string") return { colors: APP_THEME_COLORS[theme] };
  const base = APP_THEME_COLORS[theme.polarity];
  return { colors: { background: theme.app?.paper ?? base.background, foreground: theme.app?.fg ?? base.foreground } };
}
