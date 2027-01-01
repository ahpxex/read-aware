/**
 * Every tool of the agent, called through the running app. The unit tests hold
 * each tool to its rules against a host in memory; here the host is the app's:
 * its store, its reader, its dialogs, its settings. What a tool says it did is
 * read back through another tool, or seen on the screen.
 *
 * The last test compares what was called with what the app offers, so a new
 * tool comes here (or names the file that runs it) in the change that adds it.
 */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type LaunchedApp, type Locator, test } from "@ahpx/understudy";
import { answerBackgroundWork, connectModel, isCompanion, isLibrarian } from "./ai";
import { copiedTexts } from "./clipboard";
import { FakeModel } from "./fake-model";
import { FakeWeb } from "./fake-web";
import { launchReadAware } from "./readaware";
import { commitDrafts } from "./seams";
import { silenceSystemVoice } from "./system-voice";
import { calledTools, takeTools } from "./tool-hand";
import {
  backToShelf,
  BOOKS,
  bookPage,
  closeSettings,
  coverOf,
  goTo,
  openBook,
  openSettingsPage,
  showReaderControls,
  textStored,
} from "./ui";

/** Tools that another file runs in the app, and which one. */
const RUN_ELSEWHERE: Record<string, string> = {
  ask_user: "chat.e2e.ts",
  ask_user_form: "chat.e2e.ts",
  draw_figure: "figures.e2e.ts",
  export_data: "chat.e2e.ts",
  present_book_image: "figures.e2e.ts",
};

/** Tools the app can only refuse here, and why. Their work is held to the unit tests. */
const REFUSED_HERE: Record<string, string> = {
  call_plugin_service: "no built-in plugin offers a service",
  read_book_image: "the model of these tests reads no pictures",
  sync_now: "the app has no account",
};

type Shelf = {
  books: { id: string; title: string; starred?: boolean; rating?: number; tags?: string[] }[];
  total: number;
};

describe("the agent's tools in the running app", () => {
  let app: LaunchedApp;
  let main: Locator;
  let chat: Locator;
  const model = FakeModel.start();
  answerBackgroundWork(model);
  const web = FakeWeb.start();
  const files = mkdtempSync(join(tmpdir(), "readaware-e2e-agent-tools-"));
  /** The ids of the two books the library starts with. */
  const id = { refactoring: "", berger: "" };

  const librarian = async () => {
    await goTo(app, "Agent");
    return takeTools(model, isLibrarian, main);
  };
  const companion = () => takeTools(model, isCompanion, chat);
  /** Presses the button of the card a tool shows. */
  const press =
    (name: string, where = main) =>
    () =>
      where.getByRole("button", { name, exact: true }).click();

  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file, BOOKS.berger.file] });
    main = app.getByRole("main");
    chat = app.getByRole("region", { name: "Chat" });
    await connectModel(app, model);
    await openBook(app, BOOKS.refactoring.title);
    await textStored(app, BOOKS.refactoring.title);
    await backToShelf(app);
  });
  afterAll(async () => {
    await app?.close();
    await model.stop();
    await web.stop();
    rmSync(files, { recursive: true, force: true });
  });

  test("the shelf: finding, describing, rating, tagging and grouping books", async () => {
    const tools = await librarian();
    const shelf = await tools.call<Shelf>("list_books");
    assert(shelf.total).toBe(2);
    id.refactoring = shelf.books.find(({ title }) => title === BOOKS.refactoring.title)!.id;
    id.berger = shelf.books.find(({ title }) => BOOKS.berger.title.test(title))!.id;

    await tools.call("update_book", { bookId: id.berger, title: "提问的力量", starred: true, rating: 4.5 });
    await tools.call("edit_book_metadata", {
      bookId: id.berger,
      fields: { publisher: "E2E Press", subjects: ["思维"] },
    });
    await tools.call("tag_books", { bookIds: [id.berger, id.refactoring], add: ["工具书"] });
    assert(await tools.call("get_book_overview", { bookId: id.berger })).toMatchObject({
      title: "提问的力量",
      starred: true,
      rating: 4.5,
      tags: ["工具书"],
      metadata: { fields: { publisher: "E2E Press", subjects: ["思维"] } },
    });

    assert(await tools.call("manage_tags", { action: "rename", name: "工具书", to: "Work" })).toMatchObject({
      tags: [{ name: "Work", bookCount: 2 }],
    });
    await tools.call("manage_tags", { action: "remove", name: "Work" });
    assert(await tools.call("manage_tags", { action: "list" })).toMatchObject({ tags: [], total: 0 });
    assert(await tools.fail("manage_tags", { action: "remove", name: "Work" })).toContain("Work");

    const made = await tools.call<{ id: string }>("manage_collection", {
      action: "create",
      name: "Thinking",
      bookIds: [id.berger],
    });
    await tools.call("manage_collection", { action: "rename", collectionId: made.id, name: "Asking" });
    assert(await tools.call("list_collections")).toMatchObject({
      collections: [{ id: made.id, name: "Asking" }],
      total: 1,
    });
    assert((await tools.call<Shelf>("list_books", { collectionId: made.id })).books.map((book) => book.id)).toEqual([
      id.berger,
    ]);
    assert(await tools.fail("list_books", { collectionId: "nobody" })).toContain("nobody");
    assert(await tools.call("present_books", { bookIds: [id.berger, "nobody"] })).toMatchObject({
      skippedUnknown: ["nobody"],
    });
    await expect(main.getByRole("button", { name: /提问的力量/ }).first()).toBeVisible();
    await tools.call("delete_collection", { collectionId: made.id }, press("Delete collection"));
    assert(await tools.call("list_collections")).toMatchObject({ total: 0 });
    await tools.done();
  });

  test("files: checking, copying out, importing, reading, and the clipboard", async () => {
    const tools = await librarian();
    assert(await tools.call("check_book_files", { bookIds: [id.refactoring] })).toMatchObject({
      checks: [{ bookId: id.refactoring }],
      remaining: 0,
    });
    const out = join(files, "out");
    mkdirSync(out);
    await app.standIns.queue("dialog.open", [out]);
    const copies = await tools.call<{ results: { fileName: string }[] }>("export_book_files", {
      bookIds: [id.refactoring, id.berger],
    });
    assert(copies).toMatchObject({ exported: 2, failed: 0 });
    assert(readdirSync(out).sort()).toEqual(copies.results.map(({ fileName }) => fileName).sort());

    await app.standIns.queue("dialog.open", [BOOKS.karamazov.file]);
    const { books } = await tools.call<{ books: { status: string; bookId: string }[] }>("import_book");
    assert(books).toMatchObject([{ status: "imported" }]);

    // Saved in GBK, as Chinese text files were for years: 「海是一面镜子」.
    const notes = join(files, "notes.txt");
    writeFileSync(notes, Buffer.from("baa3cac7d2bbc3e6beb5d7d3", "hex"));
    await app.standIns.queue("dialog.open", [notes]);
    assert(await tools.call("read_file")).toMatchObject({ name: "notes.txt", text: "海是一面镜子", eof: true });

    const saved = join(files, "list.md");
    await app.standIns.queue("dialog.save", saved);
    assert(await tools.call("export_text_file", { filename: "list.md", content: "- 海 🌊\n" })).toEqual({
      saved: true,
    });
    assert(readFileSync(saved, "utf8")).toBe("- 海 🌊\n");
    await copiedTexts(app);
    await tools.call("copy_to_clipboard", { text: "海 🌊" });
    assert(await copiedTexts(app)).toEqual(["海 🌊"]);

    await tools.call("delete_books", { bookIds: [books[0]!.bookId] }, press("Delete book"));
    assert((await tools.call<Shelf>("list_books")).total).toBe(2);
    await tools.done();
    await goTo(app, "Library");
    await expect(coverOf(app, BOOKS.karamazov.title)).toHaveCount(0);
  });

  test("the same file under two entries is merged into one", async () => {
    // As it comes about: another device imported the same file, and its history arrives by sync.
    const sha256 = createHash("sha256").update(readFileSync(BOOKS.refactoring.file)).digest("hex");
    const bookId = crypto.randomUUID();
    await commitDrafts(
      app,
      [
        {
          type: "book.imported",
          payload: {
            bookId,
            title: "Refactoring, from the laptop",
            format: "epub",
            fileName: "refactoring.epub",
            sourceBlobKey: `bookfile:${bookId}`,
            sourceSha256: sha256,
            fileSize: readFileSync(BOOKS.refactoring.file).length,
          },
        },
      ],
      { timeout: 10_000 },
    );
    const tools = await librarian();
    assert(await tools.call("list_duplicate_books")).toMatchObject({ groups: [{ bookId: id.refactoring, count: 2 }] });
    assert(
      await tools.call("merge_duplicate_books", { bookId }, async () => {
        await expect(main.getByText("Refactoring, from the laptop")).toBeVisible();
        await press("Merge books")();
      }),
    ).toMatchObject({ committed: true, keepId: id.refactoring });
    assert((await tools.call<Shelf>("list_books")).total).toBe(2);
    await tools.done();
  });

  test("notes and highlights: written, corrected and removed", async () => {
    const tools = await librarian();
    const note = await tools.call<{ id: string }>("create_annotation", {
      bookId: id.refactoring,
      kind: "note",
      body: "Ask why before how.",
    });
    const read = await tools.call<{ items: unknown[]; revision: string }>("get_annotations", {
      bookId: id.refactoring,
      annotationId: note.id,
    });
    await tools.call("apply_annotation_changes", {
      changes: [
        { op: "updateNote", annotationId: note.id, expectedRevision: read.revision, body: "Ask why, then how." },
      ],
    });
    assert(await tools.call("get_annotations", { bookId: id.refactoring, query: "then how" })).toMatchObject({
      items: [{ id: note.id, body: "Ask why, then how." }],
    });
    await tools.call(
      "apply_annotation_changes",
      { changes: [{ op: "remove", annotationId: note.id }] },
      press("Delete annotation"),
    );
    assert(await tools.call("get_annotations", { bookId: id.refactoring })).toMatchObject({ items: [] });
    await tools.done();
  });

  test("what it knows of the reader: profile, memories and how a book is read", async () => {
    const tools = await librarian();
    assert(await tools.call("get_user_profile")).toMatchObject({ exists: false });
    const labels = { goals: "Goals", background: "Background", explanationDepth: "Depth", language: "Language" };
    await tools.call("onboard_reader", { title: "How do you read?", labels }, async () => {
      await main.getByRole("textbox", { name: "Goals" }).fill("Read one book a month");
      await press("Continue")();
      await press("Save profile and memories")();
    });
    const profile = await tools.call<{ text: string; revision: string }>("get_user_profile");
    assert(profile.text).toBe("Goals: Read one book a month");
    await tools.call(
      "update_user_profile",
      { summary: "Reads two books a month.", expectedRevision: profile.revision },
      press("Save profile"),
    );
    assert(await tools.call("get_user_profile")).toMatchObject({ text: "Reads two books a month." });

    await tools.call("remember", { content: "Reads on the train.", scope: "user", kind: "fact" });
    const found = await tools.call<{ items: { id: string }[] }>("search_memory", { query: "train" });
    const memoryId = found.items[0]!.id;
    const revision = async () =>
      (await tools.call<{ revision: string }>("manage_memory", { action: "inspect", memoryId })).revision;
    await tools.call(
      "manage_memory",
      { action: "correct", memoryId, expectedRevision: await revision(), content: "Reads on the bus." },
      async () => {
        // The card says it in the memory's words, and not by its id.
        await expect(main.getByText("Reads on the train.").last()).toBeVisible();
        await expect(main.getByText(memoryId)).toHaveCount(0);
        await press("Correct")();
      },
    );
    await tools.call(
      "manage_memory",
      { action: "setPinned", memoryId, expectedRevision: await revision(), pinned: true },
      press("Keep for good"),
    );
    assert(await tools.call("search_memory", { query: "bus" })).toMatchObject({
      items: [{ id: memoryId, content: "Reads on the bus.", pinned: true }],
    });
    await tools.call(
      "manage_memory",
      { action: "forget", memoryId, expectedRevision: await revision() },
      press("Forget"),
    );
    assert(await tools.call("search_memory", { query: "bus" })).toMatchObject({ items: [] });

    const kind = await tools.call<{ revision: string }>("classify_book", { action: "inspect", bookId: id.berger });
    await tools.call(
      "classify_book",
      { action: "classify", bookId: id.berger, narrativity: "narrative", expectedRevision: kind.revision },
      press("Treat as a story"),
    );
    assert(await tools.call("classify_book", { action: "inspect", bookId: id.berger })).toMatchObject({
      narrativity: "narrative",
    });
    await tools.done();
  });

  test("the app itself: settings, pages, plugins, sync, updates and reading time", async () => {
    const tools = await librarian();
    const fontSize = async () =>
      (
        await tools.call<{ settings: { settings: { path: string; value: unknown }[] } }>("get_settings", {
          section: "reading",
        })
      ).settings.settings.find(({ path }) => path === "reading.fontSize")?.value;
    const usual = await fontSize();
    // The whole catalog, and every receipt of a change, fit in an answer: cut short they would not be JSON.
    assert(await tools.call("get_settings")).toMatchObject({
      settings: {
        sections: { reading: assert.arrayContaining([assert.objectContaining({ path: "reading.fontSize" })]) },
      },
    });
    assert(await tools.call("get_setting_options", { path: "reading.theme", search: "nocturne" })).toMatchObject({
      options: [{ label: "Nocturne" }],
      total: 1,
    });
    assert(
      await tools.call("update_settings", {
        changes: [{ path: "reading.fontSize", value: "large", target: { kind: "global" } }],
      }),
    ).toMatchObject({ updated: true, settings: [{ path: "reading.fontSize", value: "large" }] });
    assert(await fontSize()).toBe("large");
    await tools.call("reset_reading_settings", { action: "defaults", target: { kind: "global" } });
    assert(await fontSize()).toBe(usual);

    assert(await tools.call("list_installed_plugins", { search: "voices" })).toMatchObject({ total: 1 });
    assert(await tools.call("list_plugin_services")).toMatchObject({ services: [] });
    const service = { pluginId: "dictionary", id: "define", version: "1.0.0", generation: "1" };
    await tools.fail("call_plugin_service", { service, input: {} });
    // Without a book it says where it can look, and asks no one.
    assert(await tools.call("look_up_book_metadata")).toMatchObject({
      providers: assert.arrayContaining([assert.objectContaining({ providerId: "open-library" })]),
    });
    assert(await tools.call("get_sync_status", { includeAccount: true })).toMatchObject({
      snapshot: { state: "disabled", connected: false },
      account: null,
    });
    // No card: there is nothing the reader could approve.
    assert(await tools.fail("sync_now")).toContain("Sync is not set up");
    assert(await tools.call("get_software_update")).toMatchObject({ phase: "idle", availableVersion: null });
    // Refactoring has been open for a moment, and its time is told the same way by all three.
    const stats = (request: object) => tools.call("query_reading_stats", { request });
    assert(await stats({ operation: "overview" })).toMatchObject({
      overview: { activeDays: 1 },
      books: [{ bookId: id.refactoring, activeDays: 1 }],
      total: 1,
    });
    assert(await stats({ operation: "time" })).toMatchObject({ bookId: null, totalReadingSeconds: assert.any(Number) });
    assert(await stats({ operation: "trends", period: "week" })).toMatchObject({ activeDays: 1, booksRead: 1 });
    await tools.call("navigate_app", { target: { surface: "settings", section: "about" } });
    await expect(app.getByRole("dialog", { name: "Settings" })).toBeVisible();
    await closeSettings(app);
    await tools.done();
  });

  test("conversations: started, listed, searched and cleared", async () => {
    let tools = await librarian();
    const before = await tools.call<{ threads: { id: string; current?: boolean }[] }>("query_conversation", {
      request: { operation: "threads" },
    });
    const here = before.threads.find(({ current }) => current)!.id;
    const made = await tools.call<{ target: { id: string } }>("manage_conversation", { action: "create" });
    assert(made.target.id).not.toBe(here);
    // The page shows the new conversation, and this one again once it is chosen.
    await expect(main.getByRole("button", { name: "Copy message" })).toHaveCount(0);
    await tools.call("manage_conversation", { action: "select", target: { kind: "global", id: here } });
    await tools.done();

    await app.getByRole("button", { name: "New conversation" }).click();
    await expect(main.getByRole("button", { name: "Copy message" })).toHaveCount(0);
    tools = await librarian();
    const query = <T>(request: object) => tools.call<T>("query_conversation", { request });
    assert(await query<object[]>({ operation: "search", queries: ["item 1"] })).toContainEqual(
      assert.objectContaining({ role: "assistant", content: "Item 1 is done." }),
    );
    assert((await query<object[]>({ operation: "recent", n: 20 })).length).toBe(1);
    assert(await query({ operation: "summary", threadId: here })).toMatchObject({ threadId: here });
    await tools.call("manage_conversation", { action: "clear", target: { kind: "global", id: here } }, async () => {
      await expect(main.getByText(here)).toHaveCount(0);
      await press("Clear conversation")();
    });
    assert(await query<object[]>({ operation: "search", queries: ["item 1"] })).toEqual([]);
    await tools.done();
  });

  test("the web: searching, reading a page and showing its pictures", async () => {
    const image = { url: "https://example.com/sea.png", description: "The sea" };
    web.route("POST /search", () =>
      Response.json({
        results: [{ title: "The Sea", url: "https://example.com/sea", content: "It is wide.", images: [image] }],
      }),
    );
    web.route("POST /extract", () =>
      Response.json({
        results: [{ url: "https://example.com/sea", title: "The Sea", raw_content: "It is wide and deep." }],
      }),
    );
    await web.routeOrigins(app, ["https://api.tavily.com", "https://example.com"]);
    const settings = await openSettingsPage(app, "AI", "Web search");
    await expect(settings.getByRole("switch", { name: "Allow web search" })).toHaveAttribute("aria-checked", "true");
    await settings.getByRole("combobox", { name: "Search provider" }).click();
    await app.getByRole("option", { name: "Tavily" }).click();
    await settings.getByRole("textbox", { name: "Search API key" }).fill("tvly-understudy");
    await settings.getByRole("button", { name: "Test connection" }).click();
    await expect(settings.getByText("Searching and reading web pages both work.")).toBeVisible();
    await closeSettings(app);

    const tools = await librarian();
    const found = await tools.call<{ sources: unknown[]; images: { id: string }[] }>("web_search", {
      query: "the sea",
      includeImages: true,
    });
    assert(found.sources).toMatchObject([{ title: "The Sea", url: "https://example.com/sea" }]);
    assert(await tools.call("web_fetch", { url: "https://example.com/sea" })).toMatchObject({
      text: "It is wide and deep.",
    });
    assert(
      await tools.call("present_web_images", {
        images: [
          { id: found.images[0]!.id, caption: "海" },
          { id: "x", caption: "x" },
        ],
      }),
    ).toMatchObject({ presented: 1, skipped: ["x"] });
    await tools.done();
  });

  test("inside a book: its contents, its words, its links and pictures, and where the reader is", async () => {
    await goTo(app, "Library");
    await openBook(app, BOOKS.refactoring.title);
    await showReaderControls(app);
    await app.getByRole("button", { name: "Chat" }).click();
    const tools = await companion();
    const toc = await tools.call<{ contentVersion: string; entries: { label: string; location: object }[] }>(
      "get_toc",
      {
        view: "navigation",
      },
    );
    const { contentVersion } = toc;
    assert(await tools.call("get_toc", { titleQuery: "Bad Smells" })).toMatchObject({
      chapters: [{ title: "Chapter 3 Bad Smells in Code" }],
    });
    const words = "If it stinks, change it";
    const inText = await tools.call<{ hits: { chapterIndex: number }[] }>("search_book_text", { queries: [words] });
    const { chapterIndex } = inText.hits[0]!;
    // 「当前」 is the book the conversation is about, as “current” is.
    const chapter = await tools.call<{ text: string; next: object | null }>("read_chapter", {
      chapterIndex,
      bookId: "当前",
    });
    assert(chapter.text).toContain(words);
    assert(chapter.next).not.toBeNull();
    const places = await tools.call<{ hits: { sectionIndex: number; location: object }[] }>("find_book_locations", {
      query: words,
    });
    await tools.call("open_book", { bookId: "current", location: places.hits[0]!.location });
    await expect(bookPage(app).getByText(/^“If it stinks, change it\.”/)).toBeInViewport();
    assert(await tools.call("get_reading_session")).toMatchObject({
      bookId: id.refactoring,
      status: "ready",
      location: { contentVersion },
      visibleText: assert.stringContaining(words),
    });

    const sections = await tools.call<{ items: { sectionIndex: number }[]; total: number }>(
      "list_book_navigation_targets",
      { contentVersion, kind: "sections" },
    );
    assert(sections.items[0]).toMatchObject({ sectionIndex: 0 });
    assert(sections.total).toBeGreaterThan(places.hits[0]!.sectionIndex);
    // The cover is a picture, and the printed contents are links.
    const pictures = await tools.call<{ items: { image: object }[] }>("list_book_images", {
      contentVersion,
      sectionIndex: 0,
    });
    assert(pictures.items.length).toBeGreaterThan(0);
    const links = await tools.call<{ items: { reference: object; label: string }[] }>("query_book_references", {
      request: { operation: "list", contentVersion, sectionIndex: 2 },
    });
    const [link] = links.items;
    assert(
      await tools.call("query_book_references", { request: { operation: "read", reference: link!.reference } }),
    ).toMatchObject({ status: "resolved", text: assert.stringContaining("Change Function Declaration") });
    assert(await tools.call("query_book_graph")).toMatchObject({ graph: "empty" });
    await tools.done();
  });

  test("bookmarks: kept where the reader is, renamed, returned to and deleted", async () => {
    const tools = await companion();
    const named = async () =>
      (await tools.call<{ bookmarks: { name: string }[] }>("list_bookmarks")).bookmarks.map(({ name }) => name);
    const { bookmark } = await tools.call<{ bookmark: { id: string } }>("save_bookmark", {
      kind: "location",
      name: "Smells",
    });
    assert(await named()).toEqual(["Smells"]);
    await tools.call("manage_bookmark", { action: "rename", bookmarkId: bookmark.id, name: "Bad smells" });
    assert(await named()).toEqual(["Bad smells"]);
    await tools.call("open_book", { fraction: 0.6 });
    await tools.call("manage_bookmark", { action: "open", bookmarkId: bookmark.id });
    await expect(bookPage(app).getByText(/^“If it stinks, change it\.”/)).toBeInViewport();
    await tools.call("manage_bookmark", { action: "delete", bookmarkId: bookmark.id }, press("Delete bookmark", chat));
    assert(await named()).toEqual([]);
    await tools.done();
  });

  test("reading by sentence and aloud, and what may be told ahead", async () => {
    const tools = await companion();
    await tools.call("set_spoiler_protection", { enabled: true });
    assert(
      await tools.call("request_spoiler_access", { topic: "how it ends" }, press("Reveal it", chat)),
    ).toMatchObject({ allowed: true });
    assert(await tools.call("set_spoiler_protection", { enabled: false }, press("Turn off", chat))).toMatchObject({
      protected: false,
    });
    const spoken = await silenceSystemVoice(app);
    assert(await tools.call("configure_reading_mode", { active: true })).toMatchObject({ mode: { status: "ready" } });
    // Linux's webview has no voice of its own.
    if (process.platform === "linux") calledTools.add("control_read_aloud");
    else {
      assert(await tools.call("control_read_aloud", { action: "start" })).toMatchObject({
        playback: { status: assert.stringMatching(/^(playing|advancing)$/), owner: "agent" },
      });
      await expect(async () => assert((await spoken()).length).toBeGreaterThan(0)).toPass();
      assert(await tools.call("control_read_aloud", { action: "stop" })).toMatchObject({
        playback: { status: "stopped" },
      });
    }
    assert(await tools.call("configure_reading_mode", { active: false })).toMatchObject({
      mode: { status: "inactive" },
    });
    await showReaderControls(app);
    await tools.done();
  });

  test("no tool is left out", async () => {
    await chat.getByRole("button", { name: "Close chat" }).click();
    await backToShelf(app);
    const tools = await librarian();
    const offered = new Set(model.requests.flatMap((request) => request.tools));
    let offset: number | null = 0;
    while (offset !== null) {
      const page: { items: { name: string }[]; nextOffset: number | null } = await tools.call("get_host_capabilities", {
        catalog: "tools",
        includeUnavailable: true,
        offset,
      });
      for (const { name } of page.items) offered.add(name);
      offset = page.nextOffset;
    }
    await tools.done();
    for (const [name, file] of Object.entries(RUN_ELSEWHERE))
      assert(readFileSync(join(import.meta.dir, file), "utf8")).toContain(`"${name}"`);
    // A plugin's own tools (“plugin_…”) belong to the plugin's file.
    const elsewhere = (name: string) => name.startsWith("plugin_") || name in RUN_ELSEWHERE || name in REFUSED_HERE;
    assert([...offered].filter((name) => !calledTools.has(name) && !elsewhere(name)).sort()).toEqual([]);
  });
});
