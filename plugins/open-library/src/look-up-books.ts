/**
 * The selected books looked up one after the other, with what came of it on
 * view. Closing the view leaves it going, as a single lookup is; "Stop" ends
 * it after the book it is at.
 */
import type { PluginBlock, PluginContext, PluginView, PluginViewContent } from "@read-aware/plugin-types";
import { tr } from "./strings";

type Book = { id: string; title: string };
type LookUp = (bookId: string) => Promise<number>;

/** Failures in a row after which the rest is not asked for: Open Library or the network is not there. */
const GIVE_UP_AFTER = 2;
/** Long lists stop here; the rest is counted. */
const LIST_LIMIT = 30;

const codeOf = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code ? code : "plugin/network-failed";
};

export async function lookUpBooksView(ctx: PluginContext, books: readonly Book[], lookUp: LookUp): Promise<PluginView> {
  const watchers = new Set<() => unknown>();
  const missing: Book[] = [];
  const failed: Book[] = [];
  let found = 0;
  let closed = false;
  let phase: "asking" | "stopping" | "done" = "asking";
  let failure: string | null = null;
  const handled = () => found + missing.length + failed.length;

  const run = async () => {
    let inARow = 0;
    for (const book of books) {
      if (phase === "stopping" || inARow === GIVE_UP_AFTER) break;
      try {
        if ((await lookUp(book.id)) > 0) found++;
        else missing.push(book);
        inARow = 0;
      } catch (error) {
        console.warn("Open Library: a book could not be looked up", error);
        failure = codeOf(error);
        failed.push(book);
        inARow++;
      }
      for (const show of watchers) show();
    }
    phase = "done";
    for (const show of watchers) show();
    if (closed) ctx.services.ui.showToast(outcome());
  };

  // Read when shown: a view open through a change of language speaks the new one.
  const outcome = () => tr(ctx.locale, "foundOf", { found, total: books.length });
  const titles = (title: string, list: readonly Book[]): PluginBlock[] => {
    if (!list.length) return [];
    const rows = list.slice(0, LIST_LIMIT).map((book) => ({ label: book.title, value: "" }));
    if (list.length > LIST_LIMIT)
      rows.push({ label: tr(ctx.locale, "more", { count: list.length - LIST_LIMIT }), value: "" });
    return [{ kind: "section", title, blocks: [{ kind: "keyValue", layout: "inline", rows }] }];
  };

  const render = (): PluginViewContent => {
    if (phase !== "done")
      return {
        kind: "blocks",
        blocks: [
          {
            kind: "progress",
            value: handled(),
            max: books.length,
            label: books[handled()]?.title ?? "",
            cancel: {
              id: "stop",
              label: tr(ctx.locale, "stop"),
              run: () => {
                phase = "stopping";
                return null;
              },
            },
          },
        ],
      };
    const rest = [...failed, ...books.slice(handled())];
    return {
      kind: "blocks",
      blocks: [
        { kind: "text", text: outcome() },
        ...titles(tr(ctx.locale, "notFound"), missing),
        ...(failure ? [{ kind: "error" as const, code: failure }] : []),
        ...titles(tr(ctx.locale, "notAsked"), rest),
        ...(rest.length
          ? [
              {
                kind: "actions" as const,
                actions: [
                  {
                    id: "go-on",
                    label: tr(ctx.locale, "goOn"),
                    run: async () => ({
                      view: await lookUpBooksView(ctx, rest, lookUp),
                      navigation: "replace" as const,
                    }),
                  },
                ],
              },
            ]
          : []),
      ],
    };
  };

  // Each lookup reports its own failure.
  void run();
  return ctx.services.ui.liveView(render, (changed) => {
    watchers.add(changed);
    closed = false;
    return {
      dispose() {
        watchers.delete(changed);
        closed = watchers.size === 0;
      },
    };
  });
}
