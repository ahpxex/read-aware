/**
 * What the app keeps of the books it has shown. Opening and leaving a book
 * must give back everything the book took, in each of the reader's layouts.
 */
import { describe, test } from "bun:test";
import { expect, metric } from "@ahpx/understudy";
import { openAppearance } from "../appearance";
import { launchReadAware } from "../readaware";
import { BOOKS, leaveReader, openBook, showReaderControls } from "../ui";
import { settled, turnPages, visit } from "./actions";
import { PERF_BOOKS, type PerfBookName, perfBook } from "./books";
import { MB } from "./limits";

/** A webview gives back what it drew once it has been idle for some seconds. */
const IDLE = 8_000;

const VISITED: { name: PerfBookName; scrolled: boolean }[] = [
  { name: "novel", scrolled: false },
  { name: "novel", scrolled: true },
  { name: "comic", scrolled: true },
  { name: "scan", scrolled: true },
  { name: "textPdf", scrolled: true },
];

describe("books opened and left again and again", () => {
  for (const { name, scrolled } of VISITED) {
    const label = `${name}${scrolled ? ", scrolled" : ", in pages"}`;
    // Side by side: memory, unlike time, is each app's own.
    test.concurrent(label, async () => {
      const app = await launchReadAware({ library: [BOOKS.berger.file, await perfBook(name)] });
      try {
        await settled(app);
        await openBook(app, PERF_BOOKS[name].title);
        if (name === "novel") await openAppearance(app, "Page");
        else {
          // A book of fixed pages has its few settings on one page.
          await showReaderControls(app);
          await app.getByRole("button", { name: "Reading appearance" }).click();
        }
        const modes = app.getByRole("group", { name: "Reading Mode" });
        const mode = modes.getByRole("button", { name: scrolled ? "Scroll" : "Single Page" });
        await mode.click();
        await expect(mode).toHaveAttribute("aria-pressed", "true");
        await app.keyboard.press("Escape");
        await leaveReader(app);

        const trend = await expect(app).toHoldMemory(
          async () => {
            for (let visits = 0; visits < 3; visits++) {
              await visit(app, PERF_BOOKS[name].title, 2);
              await visit(app, BOOKS.berger.title);
            }
          },
          // A leak of one window's layers is some 100 MB in three visits.
          { rounds: 6, warmup: 3, settle: IDLE, perRound: 25 * MB },
        );
        metric(`kept per round of ${label}`, Math.max(0, trend.growth), { unit: "bytes" });
      } finally {
        await app.close();
      }
    });
  }
});

test("a scan read page after page stays within bounds", async () => {
  const app = await launchReadAware({ library: [await perfBook("scan")] });
  try {
    await settled(app);
    await openBook(app, PERF_BOOKS.scan.title);
    // The whole book: issue #72 kept every page that was shown.
    const trend = await expect(app).toHoldMemory(() => turnPages(app, 6, 200), {
      rounds: 10,
      warmup: 4,
      settle: 800,
      perRound: 30 * MB,
      peak: 1_300 * MB,
    });
    metric("read a whole scan: most memory", trend.peak, { unit: "bytes", noise: 80 * MB });
  } finally {
    await app.close();
  }
});
