/**
 * The highlights & notes page as the desktop app runs it:
 * `AnnotationsWorkspace` with its observation of every book's marks
 * (`useAnnotationsWorkspace` over the annotation observer), the selected book's
 * contents read, deleting a mark through `annotations_commit`, the questions
 * asked about the books (`ai_chat_book_threads`) listed among the marks, the
 * import from another app's export files, and the export of what is listed. Only the native side answers
 * (`annotations_list`, `annotations_commit`, the file dialog and the picked
 * files' `resource_*` reads, …).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { PHONE_VIEWPORT_QUERY } from "@read-aware/ui/media";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import type { LibraryBook } from "@/features/library";
import { AppHeader } from "@/features/navigation/components/AppHeader";
import type { Highlight, Observed } from "../lib/annotation-types";
import { useAnnotationsHeaderSearch } from "../hooks/useAnnotationsHeaderSearch";
import {
  annotationsSearchOpenAtom,
  annotationsWorkspaceBookAtom,
  annotationsWorkspaceFilterAtom,
} from "../state/annotations-workspace";
import { annotationsPageRequestAtom } from "../state/page-request";
import { AnnotationsWorkspace } from "./AnnotationsWorkspace";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  // A wide window: the page docks its book list at the side (no phone media query matches).
  Object.defineProperty(app.window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }),
  });
  // No questions asked about any book, unless a test says otherwise.
  app.native.answer("ai_chat_book_threads", { messages: [], marks: [] });
  const store = getDefaultStore();
  store.set(annotationsWorkspaceBookAtom, null);
  store.set(annotationsWorkspaceFilterAtom, "all");
  store.set(annotationsSearchOpenAtom, false);
});
afterEach(() => app.cleanup());

const books = [{ id: "walden", title: "Walden", author: "Henry David Thoreau", coverUrl: null }] as LibraryBook[];

const revisionOf = (id: string) => `ann1:${id.charCodeAt(1).toString(16).padStart(64, "0")}`;

function highlight(id: string, text: string): Observed<Highlight> {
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
  expect(alert.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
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
  expect(toast.textContent).toContain("Couldn’t delete the annotation");
  expect(toast.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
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

/** A saved book-conversation message, as the store reads it. */
function message(
  id: string,
  role: "user" | "assistant",
  content: string,
  createdAt: string,
  extra: { chapterHref?: string; attachmentsJson?: string } = {},
) {
  return { id, conversationId: "walden", role, seq: 0, content, createdAt, ...extra };
}

const askedAboutWalden = {
  messages: [
    message("q1", "user", "Why does he call it quiet desperation?", "2026-12-02T10:00:00.000Z", {
      chapterHref: "chapter-1.xhtml",
      attachmentsJson: JSON.stringify([
        {
          kind: "selection",
          text: "The mass of men lead lives of quiet desperation.",
          cfiRange: "epubcfi(/6/2!/4/8,/1:0,/1:48)",
          chapterHref: "chapter-1.xhtml",
        },
      ]),
    }),
    message("a1", "assistant", "Because their resignation is **unspoken**.", "2026-12-02T10:00:05.000Z"),
    message("q2", "user", "What is this chapter arguing?", "2026-12-03T10:00:00.000Z", {
      chapterHref: "chapter-2.xhtml",
    }),
    message("a2", "assistant", "That a simpler life leaves room to think.", "2026-12-03T10:00:05.000Z"),
  ],
  marks: [],
};

test("the questions asked about a book list among its marks, each summed up by its question and answer", async () => {
  app.native.answer("annotations_list", [highlight("h1", "Simplify, simplify.")]);
  app.native.answer("ai_chat_book_threads", askedAboutWalden);
  await app.render(<AnnotationsWorkspace books={books} />);

  const passage = await app.screen.findByRole("button", { name: /Why does he call it quiet desperation/ });
  // The passage asked about, the question, and the answer's words without their formatting.
  expect(passage.textContent).toContain("The mass of men lead lives of quiet desperation.");
  expect(passage.textContent).toContain("Because their resignation is unspoken.");
  expect(app.screen.getByRole("button", { name: /What is this chapter arguing/ })).toBeDefined();
  expect(app.screen.getByRole("button", { name: /Simplify, simplify/ })).toBeDefined();
  // A thread is a note: the book counts it, and so does the notes filter.
  expect(app.screen.getByRole("navigation", { name: "Books" }).textContent).toContain("Walden, 3");
  expect(app.screen.getByRole("button", { name: "Notes 2" })).toBeDefined();

  await app.user.click(app.screen.getByRole("button", { name: "Highlights 1" }));
  expect(app.screen.queryByRole("button", { name: /quiet desperation/ })).toBeNull();
});

test("searching finds a thread by its answer's words", async () => {
  app.native.answer("annotations_list", [highlight("h1", "Simplify, simplify.")]);
  app.native.answer("ai_chat_book_threads", askedAboutWalden);
  await app.render(<AnnotationsWorkspace books={books} />);
  await app.screen.findByRole("button", { name: /quiet desperation/ });

  await app.user.click(app.screen.getByRole("button", { name: "Search highlights and notes" }));
  await app.user.type(app.screen.getByRole("searchbox"), "room to think");

  await waitUntil(() => app.screen.queryByRole("button", { name: /Simplify, simplify/ }) === null);
  expect(app.screen.getByRole("button", { name: /What is this chapter arguing/ })).toBeDefined();
  expect(app.screen.queryByRole("button", { name: /quiet desperation/ })).toBeNull();
});

test("questions the store cannot read are an error above the marks, which still list", async () => {
  app.native.answer("annotations_list", [highlight("h1", "Simplify, simplify.")]);
  app.native.fail("ai_chat_book_threads", "db/locked", "database is locked");
  await app.render(<AnnotationsWorkspace books={books} />);

  expect(await app.screen.findByRole("button", { name: /Simplify, simplify/ })).toBeDefined();
  const alert = await app.screen.findByRole("alert");
  expect(alert.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(alert.textContent).not.toContain("database is locked");

  app.native.answer("ai_chat_book_threads", askedAboutWalden);
  await app.user.click(app.screen.getByRole("button", { name: "Try again" }));
  expect(await app.screen.findByRole("button", { name: /quiet desperation/ })).toBeDefined();
  expect(app.screen.queryByRole("alert")).toBeNull();
});

/** Lets the page settle until `done` holds, a step at a time. */
const waitUntil = (done: () => boolean) => eventually(() => expect(done()).toBe(true));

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

/** A Kindle "My Clippings.txt" holding one highlight in `title`. */
function clippings(title: string, passage: string): ArrayBuffer {
  const text = [
    `${title} (Thoreau, Henry David)`,
    "- Your Highlight on page 12 | Location 180-181 | Added on Tuesday, February 19, 2019 7:32:33 PM",
    "",
    passage,
    "==========",
    "",
  ].join("\r\n");
  return new TextEncoder().encode(text).buffer as ArrayBuffer;
}

test("two books of the same title that both fail to import are each reported, once", async () => {
  app.native.answer("annotations_list", []);
  await app.render(<AnnotationsWorkspace books={books} />);
  await app.screen.findByText(/No highlights or notes yet/);
  // Two exports (two Kindles), each with a book titled Walden.
  const files: Record<string, ArrayBuffer> = {
    "resource-1": clippings("Walden", "Simplify, simplify."),
    "resource-2": clippings("Walden", "I went to the woods because I wished to live deliberately."),
  };
  app.native.answer("plugin:dialog|open", ["/Kindle-1/My Clippings.txt", "/Kindle-2/My Clippings.txt"]);
  app.native.answer("resource_open_file", ({ path }: { path: string }) => {
    const id = path.startsWith("/Kindle-1") ? "resource-1" : "resource-2";
    return { id, size: files[id]!.byteLength };
  });
  app.native.answer("resource_read", ({ id, offset, length }: { id: string; offset: number; length: number }) =>
    files[id]!.slice(offset, offset + length),
  );
  app.native.answer("resource_release", null);
  // Removed from the library while the import was being set up.
  app.native.answer("library_get_book", null);
  const errors: unknown[][] = [];
  const consoleError = console.error;
  console.error = (...args: unknown[]) => errors.push(args);

  try {
    await app.user.click(app.screen.getByRole("button", { name: "Import from another app" }));
    await app.user.click(await app.screen.findByRole("button", { name: "Choose files…" }));
    // Both are matched to the library's Walden.
    await waitUntil(() => app.screen.queryAllByRole("button", { name: "Import into Walden" }).length === 2);
    await app.user.click(app.screen.getByRole("button", { name: "Import" }));

    await waitUntil(() => app.screen.queryAllByText(/“Walden”: the import stopped/).length > 0);
    const failures = app.screen.getAllByText(/“Walden”: the import stopped/);
    expect(failures).toHaveLength(2);
    for (const failure of failures) expect(failure.textContent).toContain("This book is no longer in the library.");
    expect(errors.filter((args) => String(args[0]).includes("same key"))).toEqual([]);
  } finally {
    console.error = consoleError;
  }
});

test("the import asked for from the header's menu opens on the page, once", async () => {
  app.native.answer("annotations_list", []);
  getDefaultStore().set(annotationsPageRequestAtom, "import");
  await app.render(<AnnotationsWorkspace books={books} />);

  expect(await app.screen.findByRole("dialog", { name: "Import highlights and notes" })).toBeDefined();
  expect(getDefaultStore().get(annotationsPageRequestAtom)).toBeNull();
  await app.user.click(app.screen.getByRole("button", { name: "Cancel" }));
  await eventually(() => expect(app.screen.queryByRole("dialog")).toBeNull());
});

/** Answers a file saved from the page: `text()` is what reached it, `name()` the name it was offered under. */
function answerFileSave({ cancelled = false } = {}) {
  let bytes: number[] = [];
  app.native
    .answer("resource_create", () => {
      bytes = [];
      return { id: "resource-1", size: 0 };
    })
    .answer("resource_append", (chunk: unknown) => {
      bytes.push(...(chunk as Uint8Array));
      return bytes.length;
    })
    .answer("resource_commit", null)
    .answer("export_choose_target", cancelled ? null : "export-target-1")
    .answer("resource_save", true)
    .answer("resource_release", null)
    // The book's file cannot be opened here: its notes are written without chapters.
    .answer("library_get_book", null);
  return {
    text: () => new TextDecoder().decode(new Uint8Array(bytes)),
    name: () => (app.native.callsTo("export_choose_target")[0] as { filename: string } | undefined)?.filename,
  };
}

const exportButton = () => app.screen.getByRole<HTMLButtonElement>("button", { name: "Export notes" });

test("the notes export as one Markdown file, with the questions and their whole answers", async () => {
  app.native.answer("annotations_list", [highlight("h1", "Simplify, simplify.")]);
  app.native.answer("ai_chat_book_threads", askedAboutWalden);
  const file = answerFileSave();
  await app.render(<AnnotationsWorkspace books={books} />);
  await app.screen.findByRole("button", { name: /quiet desperation/ });

  await app.user.click(exportButton());

  expect((await app.screen.findByRole("status")).textContent).toContain("Notes exported");
  expect(file.name()).toBe("ReadAware notes.md");
  expect(file.text()).toStartWith("# Walden\n\nHenry David Thoreau\n\n> Simplify, simplify.\n\n");
  expect(file.text()).toContain(
    "> The mass of men lead lives of quiet desperation.\n\n" +
      "**Question**: Why does he call it quiet desperation?\n\n" +
      "**AI answer**:\n\nBecause their resignation is **unspoken**.",
  );
});

test("the export holds what the page lists: its book and its kind of note", async () => {
  app.native.answer("annotations_list", [highlight("h1", "Simplify, simplify.")]);
  app.native.answer("ai_chat_book_threads", askedAboutWalden);
  const file = answerFileSave();
  getDefaultStore().set(annotationsWorkspaceBookAtom, "walden");
  getDefaultStore().set(annotationsWorkspaceFilterAtom, "highlight");
  await app.render(<AnnotationsWorkspace books={books} />);
  await app.screen.findByRole("button", { name: /Simplify, simplify/ });

  await app.user.click(exportButton());

  await app.screen.findByRole("status");
  expect(file.name()).toBe("Walden – Notes.md");
  expect(file.text()).toBe("# Walden\n\nHenry David Thoreau\n\n> Simplify, simplify.\n");
});

test("an export whose save panel is cancelled says nothing, and one the disk refuses says why", async () => {
  app.native.answer("annotations_list", [highlight("h1", "Simplify, simplify.")]);
  answerFileSave({ cancelled: true });
  await app.render(<AnnotationsWorkspace books={books} />);
  await app.screen.findByRole("button", { name: /Simplify, simplify/ });
  await app.user.click(exportButton());
  await eventually(() => expect(app.native.callsTo("resource_release")).toHaveLength(1));
  await eventually(() => expect(exportButton().disabled).toBe(false));
  expect(app.screen.queryByRole("status")).toBeNull();

  answerFileSave();
  app.native.fail("resource_save", "fs/permission", "EACCES: permission denied");
  await app.user.click(exportButton());
  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Couldn’t export the notes");
  expect(toast.textContent).not.toContain("EACCES");
});

test("without the questions, which could not be read, no file is written as if it were whole", async () => {
  app.native.answer("annotations_list", [highlight("h1", "Simplify, simplify.")]);
  app.native.fail("ai_chat_book_threads", "db/locked", "database is locked");
  answerFileSave();
  await app.render(<AnnotationsWorkspace books={books} />);
  await app.screen.findByRole("button", { name: /Simplify, simplify/ });
  await app.screen.findByRole("alert");

  await app.user.click(exportButton());

  expect((await app.screen.findByRole("status")).textContent).toContain("Couldn’t export the notes");
  expect(app.native.callsTo("export_choose_target")).toEqual([]);
});

test("the export asked for from the header's menu waits for the notes, and says when there are none", async () => {
  app.native.answer("annotations_list", []);
  getDefaultStore().set(annotationsPageRequestAtom, "export");
  await app.render(<AnnotationsWorkspace books={books} />);

  expect((await app.screen.findByRole("status")).textContent).toContain("There are no notes to export.");
  expect(getDefaultStore().get(annotationsPageRequestAtom)).toBeNull();
  // On the page itself there is nothing to press.
  expect(exportButton().disabled).toBe(true);
});

test("an export asked for while the notes are being read waits for them, and fails with them", async () => {
  const reading = Promise.withResolvers<void>();
  app.native.answer("annotations_list", async () => {
    await reading.promise;
    throw { code: "db/locked", message: "database is locked" };
  });
  getDefaultStore().set(annotationsPageRequestAtom, "export");
  await app.render(<AnnotationsWorkspace books={books} />);
  expect(getDefaultStore().get(annotationsPageRequestAtom)).toBe("export");

  reading.resolve();

  const toast = await app.screen.findByText(/Couldn’t export the notes/);
  expect(toast).toBeDefined();
  expect(app.screen.queryByText("There are no notes to export.")).toBeNull();
});

/** The page on a phone, under the header that shows its title and opens its search. */
function OnPhone() {
  return (
    <>
      <AppHeader
        activeTopNav="annotations"
        navigationPlacement="bottom"
        isImporting={false}
        onImport={() => {}}
        onImportFolder={() => {}}
        onOpenSettings={() => {}}
        onOpenSearch={() => {
          throw new Error("the app's search opened instead of the page's");
        }}
        pageSearch={useAnnotationsHeaderSearch()}
        onTopNavChange={() => {}}
      />
      <AnnotationsWorkspace books={books} />
    </>
  );
}

async function renderOnPhone() {
  Object.defineProperty(app.window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: query === PHONE_VIEWPORT_QUERY,
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }),
  });
  // The navigation stands at the bottom, and the title in the header, on a phone's system only.
  Object.defineProperty(app.window.navigator, "userAgent", { configurable: true, value: "Android 16; Mobile" });
  app.native.answer("text_services_list", { lookUp: false, share: false, apps: [] });
  app.native.answer("annotations_list", [highlight("h1", "Simplify, simplify.")]);
  app.native.answer("ai_chat_book_threads", askedAboutWalden);
  app.native.answer("library_get_book", null);
  await app.render(<OnPhone />);
  await app.screen.findByRole("button", { name: /Simplify, simplify/ });
}

test("on a phone the title chooses the kind of note or the book, and the page keeps no filters of its own", async () => {
  await renderOnPhone();
  const title = app.screen.getByRole("combobox", { name: "Show" });
  expect(title.textContent).toBe("All notes");
  expect(app.screen.queryByRole("button", { name: /^Highlights/ })).toBeNull();
  const choose = async (name: string) => {
    await app.user.click(title);
    await app.user.click(app.screen.getByRole("option", { name: new RegExp(`^${name},`) }));
    expect(title.textContent).toBe(name);
  };

  await choose("Highlights");
  expect(app.screen.queryByRole("button", { name: /quiet desperation/ })).toBeNull();
  await choose("Notes");
  expect(app.screen.queryByRole("button", { name: /Simplify, simplify/ })).toBeNull();
  // A book is all of its marks, whatever kind was shown before.
  await choose("Walden");
  expect(app.screen.getByRole("button", { name: /Simplify, simplify/ })).toBeDefined();
  expect(app.screen.getByRole("button", { name: /quiet desperation/ })).toBeDefined();
  await choose("All notes");
});

/** Opens the page's search from the header's menu: with no layout here, the header finds no room for its icon. */
async function openSearch() {
  await app.user.click(app.screen.getByRole("button", { name: "More" }));
  await app.user.click(app.screen.getByRole("button", { name: "Search" }));
  return app.screen.getByRole("searchbox", { name: "Search highlights and notes" });
}

test("on a phone the header's search looks through the notes, in the title's place", async () => {
  await renderOnPhone();
  const field = await openSearch();
  expect(app.document.activeElement === field).toBe(true);
  expect(app.screen.queryByRole("combobox")).toBeNull();
  await app.user.type(field, "room to think");
  await waitUntil(() => app.screen.queryByRole("button", { name: /Simplify, simplify/ }) === null);
  expect(app.screen.getByRole("button", { name: /What is this chapter arguing/ })).toBeDefined();

  await app.user.click(app.screen.getByRole("button", { name: "Close search" }));
  expect(app.screen.getByRole("combobox", { name: "Show" }).textContent).toBe("All notes");
  expect(app.screen.getByRole("button", { name: /Simplify, simplify/ })).toBeDefined();
});

test("a search left with words in it is there on return, one left empty is not", async () => {
  await renderOnPhone();
  await openSearch();
  await app.render(null);
  expect(getDefaultStore().get(annotationsSearchOpenAtom)).toBe(false);

  await app.render(<OnPhone />);
  await app.user.type(await openSearch(), "simplify");
  await app.render(null);
  await app.render(<OnPhone />);
  const field = await app.screen.findByRole<HTMLInputElement>("searchbox");
  expect(field.value).toBe("simplify");
  // It does not raise the keyboard over what it found, and emptied it stays for the next words.
  expect(app.document.activeElement === field).toBe(false);
  await app.user.clear(field);
  expect(app.screen.getByRole("searchbox")).toBeDefined();
});
