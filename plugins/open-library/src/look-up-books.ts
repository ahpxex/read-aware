/**
 * The selected books looked up one after the other, each with what was found
 * for it as it comes in. Closing the view leaves it going, as a single lookup
 * is; "Stop" ends it after the book it is at. The books the catalogue does not
 * have can be handed to the Agent, which searches the web for them.
 */
import type {
  PluginBlock,
  PluginContext,
  PluginListItem,
  PluginView,
  PluginViewContent,
} from "@read-aware/plugin-types";
import { describeFinds, type Finds } from "./finds";
import { tr } from "./strings";

export type Book = { id: string; title: string; author?: string };
/** Looks a book up and says what was found; null when the catalogue does not have it. */
export type LookUp = (bookId: string) => Promise<Finds | null>;

/** Failures in a row after which the rest is not asked for: Open Library or the network is not there. */
const GIVE_UP_AFTER = 2;
/** Long lists stop here; the rest is counted. */
const LIST_LIMIT = 100;
/** As many books as the Agent is asked about at once: each takes it a search of its own. */
const AGENT_LIMIT = 20;

const codeOf = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code ? code : "plugin/network-failed";
};

export async function lookUpBooksView(ctx: PluginContext, books: readonly Book[], lookUp: LookUp): Promise<PluginView> {
  const watchers = new Set<() => unknown>();
  const found: { book: Book; finds: Finds }[] = [];
  const missing: Book[] = [];
  const failed: Book[] = [];
  let closed = false;
  let phase: "asking" | "stopping" | "done" = "asking";
  let failure: string | null = null;
  const handled = () => found.length + missing.length + failed.length;

  const run = async () => {
    let inARow = 0;
    for (const book of books) {
      if (phase === "stopping" || inARow === GIVE_UP_AFTER) break;
      try {
        const finds = await lookUp(book.id);
        if (finds) found.push({ book, finds });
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
  const outcome = () => tr(ctx.locale, "foundOf", { found: found.length, total: books.length });
  const rows = (items: PluginListItem[]): PluginBlock[] => {
    if (!items.length) return [];
    const more = items.length - LIST_LIMIT;
    return [
      { kind: "list", items: items.slice(0, LIST_LIMIT) },
      ...(more > 0
        ? [{ kind: "text" as const, text: tr(ctx.locale, "more", { count: more }), tone: "muted" as const }]
        : []),
    ];
  };
  const named = (list: readonly Book[]) =>
    rows(list.map(({ id, title, author }) => ({ id, title, ...(author ? { subtitle: author } : {}) })));
  const findings = () =>
    rows(
      found.map(({ book, finds }) => ({ id: book.id, title: book.title, subtitle: describeFinds(ctx.locale, finds) })),
    );

  /** The question for the Agent, in the reader's language: they read it before they send it. */
  const question = () =>
    [
      tr(ctx.locale, "agentQuestion"),
      ...missing.slice(0, AGENT_LIMIT).map(({ title, author }) => `- ${author ? `${title} — ${author}` : title}`),
    ].join("\n");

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
          ...findings(),
        ],
      };
    const rest = [...failed, ...books.slice(handled())];
    return {
      kind: "blocks",
      blocks: [
        { kind: "text", text: outcome() },
        ...(failure ? [{ kind: "error" as const, code: failure }] : []),
        ...findings(),
        ...(missing.length
          ? [
              {
                kind: "section" as const,
                title: tr(ctx.locale, "notFound"),
                actions: [{ id: "ask-agent", label: tr(ctx.locale, "askAgent"), run: () => ({ draft: question() }) }],
                blocks: named(missing),
              },
            ]
          : []),
        ...(rest.length
          ? [
              {
                kind: "section" as const,
                title: tr(ctx.locale, "notAsked"),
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
                blocks: named(rest),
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
