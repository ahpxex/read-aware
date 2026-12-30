import { expect, test } from "bun:test";
import type { RegisteredPluginTheme } from "@/features/plugins/lib/plugin-types";
import { APP_THEME_COLORS, appThemeSwatch } from "./app-theme-swatch";

const css = await Bun.file(new URL("../../../index.css", import.meta.url)).text();

test("a built-in theme's swatch is painted with the stylesheet's own paper and ink", () => {
  const dark = css.slice(css.indexOf('html[data-theme="dark"] {'));
  for (const [theme, block] of [
    ["light", css],
    ["dark", dark],
  ] as const) {
    const token = (name: string) => new RegExp(`--color-${name}: (#[0-9a-f]{6});`).exec(block)?.[1];
    expect(APP_THEME_COLORS[theme]).toEqual({ background: token("paper")!, foreground: token("fg")! });
  }
});

test("a plugin's theme shows its own colors, and its base theme's where it names none", () => {
  const theme = (app: object) => ({ polarity: "dark", app }) as unknown as RegisteredPluginTheme;
  expect(appThemeSwatch(theme({ paper: "#102030", fg: "#fefefe" })).colors).toEqual({
    background: "#102030",
    foreground: "#fefefe",
  });
  expect(appThemeSwatch(theme({ surface: "#000000" })).colors).toEqual(APP_THEME_COLORS.dark);
});
