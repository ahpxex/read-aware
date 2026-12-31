/**
 * Z-Library: sign in with a Z-Library account, search the catalogue, and stream
 * a chosen book straight into the ReadAware library.
 */
import type { PluginModule } from "@read-aware/plugin-types";
import { registerZLibraryTools } from "./agent-tools";
import { ZlibClient } from "./client";
import { createDownloadController, type DownloadController } from "./download";
import { localized } from "./strings";
import { searchForQuery, searchFormView, settingsRoot } from "./views";

let activeController: DownloadController | null = null;

const plugin: PluginModule = {
  activate(ctx) {
    const client = new ZlibClient(ctx);
    const controller = createDownloadController(client);
    activeController = controller;
    const settingsPage = ctx.contributions.settingsPage;
    if (settingsPage) settingsPage.register({ view: () => settingsRoot(ctx, client, controller) });
    ctx.contributions.commands.register({
      id: "search",
      title: localized("commandSearch"),
      icon: "magnifying-glass",
      keywords: "zlibrary z-library download search 下载 电子书",
      run: () => ({ view: searchFormView(ctx, client, controller) }),
    });
    ctx.contributions.commands.register({
      id: "account",
      title: localized("commandAccount"),
      icon: "globe",
      keywords: "zlibrary z-library login sign in account 登录 账号",
      run: async () => ({ view: await settingsRoot(ctx, client, controller) }),
    });
    ctx.contributions.contextActions.register({
      id: "lookup",
      title: localized("contextLookup"),
      icon: "magnifying-glass",
      surface: "book",
      presentation: "dialog",
      run: async (input) => {
        if (input.surface !== "book") return;
        let query = input.book.author ? `${input.book.title} ${input.book.author}` : input.book.title;
        try {
          const record = await ctx.domains.library?.queries.books.getMetadata(input.book.id);
          const value = record?.fields.find((field) => field.field === "identifiers")?.value;
          if (Array.isArray(value)) {
            const isbn = value.find(
              (entry) => entry && typeof entry === "object" && (entry as { scheme?: unknown }).scheme === "isbn",
            ) as { value?: unknown } | undefined;
            if (isbn && typeof isbn.value === "string" && isbn.value) query = isbn.value;
          }
        } catch (error) {
          console.warn("Z-Library: reading the book identifiers failed", error);
        }
        return searchForQuery(ctx, client, controller, query);
      },
    });
    registerZLibraryTools(ctx, client);
  },
  deactivate() {
    activeController?.dispose();
    activeController = null;
  },
};

export default plugin;
