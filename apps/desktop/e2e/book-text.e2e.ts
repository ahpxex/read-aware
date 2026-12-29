/**
 * The text of a book, outside the app: the app prepares it once the book is
 * open, and `ra` reads and searches what it prepared, while the app runs.
 */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { expect, type LaunchedApp, test } from "@ahpx/understudy";
import { launchReadAware, raBinary, REPO_ROOT } from "./readaware";
import { BOOKS, CHAPTER_3_HEADING, openBook } from "./ui";

type Chapter = { chapter: number; title: string | null; chars: number };

describe("a book's text through `ra`", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file] });
  });
  afterAll(() => app?.close());

  /** What a `ra` command answers in JSON, a refusal included. */
  const ra = async (...command: string[]) => {
    const child = Bun.spawn([raBinary(), "--data-dir", app.profile.dataDir, "--json", ...command], {
      cwd: REPO_ROOT,
      stdout: "pipe",
      stderr: "inherit",
    });
    const [answer, code] = await Promise.all([new Response(child.stdout).json(), child.exited]);
    return { answer, code };
  };
  const bookId = async () => (await ra("books", "list")).answer.books[0].id as string;

  test("before the book was opened, `ra` says that there is no text yet, not that nothing was found", async () => {
    const { answer, code } = await ra("books", "search", "refactoring", "--book", await bookId());
    assert(code).toBe(1);
    assert(answer.error.text.status).toBe("missing");
    assert(answer.error.message).toContain("Open the book in the ReadAware app");
  });

  test("once it is open, its chapters are listed, searched and read beside the running app", async () => {
    await openBook(app, BOOKS.refactoring.title);
    const id = await bookId();
    let chapters: Chapter[] = [];
    await expect(async () => {
      const { answer, code } = await ra("books", "toc", id);
      assert(code).toBe(0);
      chapters = answer.chapters;
    }).toPass({ timeout: 90_000 });
    const third = chapters.find(({ title }) => title && CHAPTER_3_HEADING.test(title))!;
    assert(third.chars).toBeGreaterThan(1000);

    const words = "Now comes the dilemma";
    const { answer: found } = await ra("books", "search", words, "--book", id);
    const [hit] = found.hits;
    assert(hit).toMatchObject({ bookId: id, chapter: third.chapter, match: "exact" });

    // A result's place is a place to read from.
    const at = String(hit.offset);
    const { answer: passage } = await ra("books", "read", id, String(hit.chapter), "--offset", at, "--limit", "400");
    assert(passage.text).toContain(words);
    assert(passage.nextOffset).toBeGreaterThan(hit.offset);

    // The reader has only just opened it: nothing they have not read is let out.
    const { answer: kept, code } = await ra("books", "read", id, String(hit.chapter), "--so-far");
    assert(code).toBe(1);
    assert(JSON.stringify(kept)).not.toContain(words);
  }, 120_000);
});
