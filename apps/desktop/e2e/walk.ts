/** The walk of `book-walk.ts`, run in the app on the book that is open there. */
import { expect as assert } from "bun:test";
import { join } from "node:path";
import type { LaunchedApp } from "@ahpx/understudy";
import type { Walk, WalkOptions } from "../../web/tests/helpers/walking";
import { REPO_ROOT } from "./readaware";

let script: Promise<string> | undefined;
const walker = () =>
  (script ??= (async () => {
    const entry = join(REPO_ROOT, "apps/web/tests/helpers/book-walk-page.ts");
    const built = await Bun.build({ entrypoints: [entry], format: "iife" });
    return built.outputs[0]!.text();
  })());

/** What `book-walk-page.ts` leaves on the window. */
type WalkingWindow = { walkOpenBook(options: WalkOptions): Promise<Walk> };

/** Turns every page of the open book to the last, and back: fails on whatever the walk complains of. Returns how many pages it has. */
export async function walkOpenBook(app: LaunchedApp, words: string[], budgetMs = 100_000): Promise<number> {
  await app.evaluate(`(() => { ${await walker()} })()`);
  const { pages, problems, unfinished } = await app.evaluate(
    (options) => (window as unknown as WalkingWindow).walkOpenBook(options),
    { words, budgetMs },
    { timeout: budgetMs + 20_000 },
  );
  assert({ problems, unfinished }).toEqual({ problems: [], unfinished: false });
  return pages;
}
