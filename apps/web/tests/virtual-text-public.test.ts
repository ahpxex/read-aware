import { expect, test } from "bun:test";
import { withDom } from "./helpers/foliate-dom";
import { localKV, flushLocalKV } from "@/platform/local-store";
import { bindVirtualBook } from "@/features/plugins/lib/virtual-books";
import { buildPluginContext } from "@/features/plugins/runtime/plugin-context";
import { getPersistedBookTextIndex } from "@/features/library/lib/book-text-store";
import { BOOK_TEXT_COMMANDS, createBookTextIpc } from "./helpers/book-text-ipc";
import { libraryBookRow } from "./fixtures/native-rows";
import { installNativeShell } from "./helpers/native-shell";
import { createBookTextPort } from "@/features/ai/agent/ports/book-text-port";

test("registered virtual content flows through public text tasks, plugin text state and Agent with invalidation and retirement fences", async () =>
  withDom(async () => {
    const bookId = crypto.randomUUID(),
      registryKey = "read-aware-virtual-books";
    // Each plugin's one text-state document, as `plugin_documents` keeps it (32-hex revisions).
    const history = new Map<
        string,
        { id: string; json: string; bookId: string | null; anchor: string | null; updatedAt: string; revision: string }
      >(),
      bookText = createBookTextIpc();
    const row = libraryBookRow(bookId, { title: "Feed", format: "virtual", fileLocal: false });
    let revisions = 0;
    const native = installNativeShell()
      .answer("plugin_docs_get", ({ pluginId }: { pluginId: string }) => history.get(pluginId) ?? null)
      .answer(
        "plugin_docs_put",
        (args: { pluginId: string; id: string; json: string; bookId?: string | null; anchor?: string | null }) => {
          const revision = (++revisions).toString(16).padStart(32, "0");
          history.set(args.pluginId, {
            id: args.id,
            json: args.json,
            bookId: args.bookId ?? null,
            anchor: args.anchor ?? null,
            updatedAt: new Date().toISOString(),
            revision,
          });
          return null;
        },
      )
      .answer("library_get_book", row)
      .answer("library_load", [row])
      // Each promoted plugin recovers its durable jobs; these have none.
      .answer("durable_job_list", [])
      .answer("set_kv", null)
      .answer("delete_kv", null);
    for (const command of BOOK_TEXT_COMMANDS)
      native.answer(command, (args: Record<string, unknown>) => bookText(command, args));
    const savedRegistry = localKV.getItem(registryKey);
    const provider = buildPluginContext(
      {
        id: "virtual-index",
        name: "Feed",
        version: "1",
        schemaVersion: 1,
        requires: {},
        permissions: ["library:write"],
      },
      "1",
      [],
    );
    const consumer = buildPluginContext(
      {
        id: "virtual-index-consumer",
        name: "Text",
        version: "1",
        schemaVersion: 1,
        requires: {},
        permissions: ["library:write", "reading:write"],
      },
      "1",
      [],
    );
    let loads = 0,
      text = "First virtual chapter has enough prose to form a durable indexed chapter for the Agent.";
    try {
      provider.lifecycle.promote();
      consumer.lifecycle.promote();
      provider.context.contributions.contentProviders.register({
        id: "feed",
        load: async () => {
          loads++;
          return { sections: [{ id: "article", title: "Article", html: `<p>${text}</p>` }] };
        },
      });
      bindVirtualBook(bookId, { pluginId: "virtual-index", providerId: "feed", key: "one" });
      await flushLocalKV();
      const library = consumer.context.domains.library!,
        book = library.queries.books;
      expect(await book.getTextState(bookId)).toMatchObject({ status: "unprepared", contentVersion: null });
      expect(loads).toBe(0);
      const task = await library.commands!.books.prepareText(bookId);
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(Error("Text task did not settle")), 2000);
        library.events.observeTextTask(bookId, task.taskId, (state) => {
          if (state.status === "completed") {
            clearTimeout(timeout);
            resolve();
          }
          if (state.status === "failed") {
            clearTimeout(timeout);
            reject(Error(state.errorCode));
          }
        });
      });
      expect((await book.listTextTaskHistory(bookId)).items[0]).toMatchObject({
        requestAvailable: true,
        interrupted: false,
        snapshot: { status: "completed" },
      });
      const indexed = await getPersistedBookTextIndex(bookId);
      expect(indexed!.chapters[0]!.hrefs).toEqual(["article"]);
      const agent = createBookTextPort();
      expect((await agent.getToc(bookId))[0]!.title).toBe("Article");
      expect(await agent.getChapterText(bookId, 0)).toContain(text);
      const old = (await book.getTextState(bookId)).contentVersion;
      text = "Updated virtual article contains distinct new prose and must not reuse the old derived chapter.";
      await provider.context.domains.library!.commands!.books.invalidateVirtualBook({ providerId: "feed", key: "one" });
      expect(await getPersistedBookTextIndex(bookId)).toBeNull();
      expect((await book.getTextState(bookId)).status).toBe("unprepared");
      expect(await agent.getChapterText(bookId, 0)).toContain(text);
      expect((await book.getTextState(bookId)).contentVersion).not.toBe(old);
      provider.lifecycle.stop();
      expect((await book.getTextState(bookId)).status).toBe("unavailable");
      await expect(agent.getChapterText(bookId, 0)).rejects.toMatchObject({ code: "library/content-unavailable" });
      expect(bookText.store.books.has(bookId)).toBe(true); // Unavailable does not destroy retained private data.
    } finally {
      provider.lifecycle.stop();
      consumer.lifecycle.stop();
      await Promise.all([provider.lifecycle.drainCleanups(), consumer.lifecycle.drainCleanups()]);
      if (savedRegistry === null) localKV.removeItem(registryKey);
      else localKV.setItem(registryKey, savedRegistry);
      await flushLocalKV();
      native.restore();
    }
  }));
