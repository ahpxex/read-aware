import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LOCALES } from "@/lib/i18n";

const root = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const pictures = (locale: string) => readdirSync(join(root, "public/illustrations", locale)).sort();
const inBothThemes = (scenes: string[]) =>
  scenes.flatMap((scene) => [`${scene}-dark.webp`, `${scene}-light.webp`]).sort();

describe("illustrations", () => {
  const homepage = ["hero", "hero-narrow", "memory", "plugins", "reader", "sync"];

  test.each([...LOCALES])("the homepage has its own pictures in %s, light and dark", (locale) => {
    expect(pictures(locale)).toEqual(expect.arrayContaining(inBothThemes(homepage)));
  });

  test("a page about a subject finds the picture it asks for in its language", () => {
    const routes = readdirSync(join(root, "src/routes"), { recursive: true, encoding: "utf8" });
    const asked = routes
      .filter((file) => file.endsWith(".tsx"))
      .flatMap((file) => [...read(`src/routes/${file}`).matchAll(/<Plate\s+base="([^"]+)"\s+locale="([^"]+)"/g)])
      .map(([, base, locale]) => `public/illustrations/${locale}/${base}`);
    expect(asked.length).toBeGreaterThan(10);
    const missing = asked.flatMap((path) => inBothThemes([path])).filter((path) => !existsSync(join(root, path)));
    expect(missing).toEqual([]);
  });

  test("the preloads and the pages ask for the same version", () => {
    const [shown] = read("src/components/Plate.tsx").match(/\?v=\d+/)!;
    expect(read("scripts/prerender.mjs").match(/\.webp(\?v=\d+)/)![1]).toBe(shown);
  });
});
