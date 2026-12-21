/**
 * The highlights & notes page as the desktop app runs it:
 * `AnnotationsWorkspace` with its observation of every book's marks
 * (`useAnnotationsWorkspace` over the annotation observer), the selected book's
 * contents read, deleting a mark through `annotations_commit`, and the
 * import's entry. Only the native store answers (`annotations_list`,
 * `annotations_commit`, …).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { wait } from "@read-aware/ui/testing";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import type { LibraryBook } from "@/features/library";
import type { Highlight } from "../lib/annotation-types";
import {
  annotationsWorkspaceBookAtom,
  annotationsWorkspaceFilterAtom,
  annotationsWorkspaceQueryAtom,
} from "../state/annotations-workspace";
import { AnnotationsWorkspace } from "./AnnotationsWorkspace";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  // A wide window: the page docks its book list at the side (no phone media query matches).
  Object.defineProperty(app.window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }),
  });
  const store = getDefaultStore();
  store.set(annotationsWorkspaceBookAtom, null);
  store.set(annotationsWorkspaceFilterAtom, "all");
  store.set(annotationsWorkspaceQueryAtom, "");
});
afterEach(() => app.cleanup());

const books = [{ id: "walden", title: "Walden", author: "Henry David Thoreau", coverUrl: null }] as LibraryBook[];

const revisionOf = (id: string) => `ann1:${id.charCodeAt(1).toString(16).padStart(64, "0")}`;

function highlight(id: string, text: string): Highlight {
  return {
    id,
    bookId: "walden",
    type: "highlight",
    color: "yellow",
    cfiRange: "epubcfi(/6/2!/4/2,/1:0,/1:10)",
    chapterHref: "chapter-1.xhtml",
    text,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    // The store's observation token for this read of the mark.
    revision: revisionOf(id),
  };
}

test("marks the store cannot read are an error with a retry, never 'no highlights yet'", async () => {
  app.native.fail("annotations_list", "db/locked", "database is locked");
  await app.render(<AnnotationsWorkspace books={books} />);

  const alert = await app.screen.findByRole("alert");
  expect(alert.textContent).toContain("The local database is busy. Try again in a moment.");
  expect(alert.textContent).not.toContain("database is locked");
  expect(app.screen.queryByText(/No highlights or notes yet/)).toBeNull();

  app.native.answer("annotations_list", [highlight("h1", "Simplify, simplify.")]);
  await app.user.click(app.screen.getByRole("button", { name: "Try again" }));
  expect(await app.screen.findByRole("button", { name: /Simplify, simplify/ })).toBeDefined();
  expect(app.screen.queryByRole("alert")).toBeNull();
});

test("a delete the store refuses keeps the mark and says why", async () => {
  app.native.answer("annotations_list", [highlight("h1", "Simplify, simplify.")]);
  await app.render(<AnnotationsWorkspace books={books} />);
  await app.screen.findByRole("button", { name: /Simplify, simplify/ });
  app.native.fail("annotations_commit", "db/locked", "database is locked");

  await app.user.click(app.screen.getByRole("button", { name: "Delete" }));

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Couldn't delete the annotation");
  expect(toast.textContent).toContain("The local database is busy. Try again in a moment.");
  expect(toast.textContent).not.toContain("database is locked");
  expect(app.screen.getByRole("button", { name: /Simplify, simplify/ })).toBeDefined();
  // The delete was conditioned on the revision the page showed.
  const [commit] = app.native.callsTo("annotations_commit") as Array<{ conditions: unknown }>;
  expect(commit?.conditions).toEqual([{ annotationId: "h1", expectedRevision: revisionOf("h1") }]);
});

test("a deleted mark leaves the page once the store has removed it", async () => {
  let stored = [highlight("h1", "Simplify, simplify."), highlight("h2", "Our life is frittered away by detail.")];
  app.native.answer("annotations_list", () => stored);
  await app.render(<AnnotationsWorkspace books={books} />);
  await app.screen.findByRole("button", { name: /Simplify, simplify/ });
  app.native.answer("annotations_commit", () => {
    stored = stored.filter((mark) => mark.id !== "h1");
    return { atomic: true, changes: [{ annotationId: "h1", revision: null }] };
  });

  await app.user.click(app.screen.getAllByRole("button", { name: "Delete" })[0]!);

  await waitUntil(() => app.screen.queryByRole("button", { name: /Simplify, simplify/ }) === null);
  expect(app.screen.getByRole("button", { name: /frittered away/ })).toBeDefined();
  // The book list counts what is left.
  expect(app.screen.getByRole("navigation", { name: "Books" }).textContent).toContain("Walden, 1");
});

/** Lets the page settle until `done` holds, a step at a time. */
async function waitUntil(done: () => boolean) {
  for (let step = 0; step < 50 && !done(); step++) await wait(20);
  expect(done()).toBe(true);
}

test("deleting a book's last mark keeps the page on that book, still named as the book", async () => {
  let stored = [highlight("h1", "Simplify, simplify.")];
  app.native.answer("annotations_list", () => stored);
  // Choosing a book reads its contents for chapter headings, starting from its
  // record; without one there are no headings, and the marks list ungrouped.
  app.native.answer("library_get_book", null);
  getDefaultStore().set(annotationsWorkspaceBookAtom, "walden");
  await app.render(<AnnotationsWorkspace books={books} />);
  await app.screen.findByRole("button", { name: /Simplify, simplify/ });
  app.native.answer("annotations_commit", () => {
    stored = [];
    return { atomic: true, changes: [{ annotationId: "h1", revision: null }] };
  });

  await app.user.click(app.screen.getByRole("button", { name: "Delete" }));

  await waitUntil(() => app.screen.queryByRole("button", { name: /Simplify, simplify/ }) === null);
  // Walden is still in the library: the page is on it, now without marks.
  expect(app.screen.getByRole("region", { name: "Walden" })).toBeDefined();
  expect(app.screen.getByRole("heading", { name: "Walden" })).toBeDefined();
  const current = app.screen.getAllByRole("button").find((button) => button.getAttribute("aria-current") === "true");
  expect(current?.textContent).toBe("Walden, 0");
});
