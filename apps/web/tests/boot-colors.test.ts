/**
 * What a window shows before the app paints, it shows in the app's own colors.
 *
 * Three things paint before React mounts, and none of them can read the
 * stylesheet: the native window's background (tauri.conf.json, and
 * `paper_color` in the desktop shell when it swaps in dark), then the boot
 * splash's inline CSS in index.html. Each holds its own copy of the paper
 * and text tokens in src/index.css, so each copy is checked against them here.
 * When the app's paper changed from warm to neutral, these copies did not
 * follow, and every launch opened on the old warm paper.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const web = resolve(import.meta.dir, "..");
const read = (path: string) => readFileSync(resolve(web, path), "utf8");

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  if (!match) throw new Error(`No rule for ${selector}`);
  return match[1]!;
}

function declaration(block: string, property: string): string {
  const match = new RegExp(`(?:^|[;\\s])${property.replace(/[-]/g, "\\-")}\\s*:\\s*([^;]+);`).exec(block);
  if (!match) throw new Error(`No ${property} in ${block.trim().slice(0, 80)}…`);
  return match[1]!.trim().toLowerCase();
}

const css = read("src/index.css");
const app = {
  light: {
    paper: declaration(rule(css, "@theme"), "--color-paper"),
    fg: declaration(rule(css, "@theme"), "--color-fg"),
  },
  dark: {
    paper: declaration(rule(css, 'html[data-theme="dark"]'), "--color-paper"),
    fg: declaration(rule(css, 'html[data-theme="dark"]'), "--color-fg"),
  },
};

describe("boot colors", () => {
  test("the app's paper tokens are plain hex colors every copy can hold", () => {
    for (const theme of [app.light, app.dark]) {
      expect(theme.paper).toMatch(/^#[0-9a-f]{6}$/);
      expect(theme.fg).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  test("the boot splash paints the app's paper and text in both themes", () => {
    const html = read("index.html");
    const splash = /<style>([\s\S]*?)<\/style>/.exec(html)![1]!;
    expect(declaration(rule(splash, "html"), "background")).toBe(app.light.paper);
    expect(declaration(rule(splash, "#ra-splash"), "background")).toBe(app.light.paper);
    expect(declaration(rule(splash, "#ra-splash"), "color")).toBe(app.light.fg);

    // A forced dark theme, and the OS scheme when nothing is forced.
    expect(declaration(rule(splash, 'html[data-theme="dark"]'), "background")).toBe(app.dark.paper);
    expect(declaration(rule(splash, 'html[data-theme="dark"] #ra-splash'), "background")).toBe(app.dark.paper);
    expect(declaration(rule(splash, 'html[data-theme="dark"] #ra-splash'), "color")).toBe(app.dark.fg);
    const system = /@media \(prefers-color-scheme: dark\) \{([\s\S]*?)\n {6}\}/.exec(splash)![1]!;
    expect(declaration(rule(system, 'html:not([data-theme="light"])'), "background")).toBe(app.dark.paper);
    expect(declaration(rule(system, 'html:not([data-theme="light"]) #ra-splash'), "background")).toBe(app.dark.paper);
    expect(declaration(rule(system, 'html:not([data-theme="light"]) #ra-splash'), "color")).toBe(app.dark.fg);
  });

  test("the native window opens on the app's paper, light from the config and dark from the shell", () => {
    const config = JSON.parse(read("../desktop/src-tauri/tauri.conf.json")) as {
      app: { windows: Array<{ label: string; backgroundColor?: string }> };
    };
    const main = config.app.windows.find((window) => window.label === "main")!;
    expect(main.backgroundColor?.toLowerCase()).toBe(app.light.paper);

    const shell = read("../desktop/src-tauri/src/lib.rs");
    const paperColor = /fn paper_color\(dark: bool\)[^{]*\{([\s\S]*?)\n\}/.exec(shell)![1]!;
    const colors = [...paperColor.matchAll(/Color\(0x(\w\w), 0x(\w\w), 0x(\w\w), 0xff\)/g)].map(([, r, g, b]) =>
      `#${r}${g}${b}`.toLowerCase(),
    );
    // `if dark { … } else { … }`
    expect(colors).toEqual([app.dark.paper, app.light.paper]);
  });
});
