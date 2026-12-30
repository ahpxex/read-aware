/**
 * A dictionary dialog that shows its entry while the model writes it.
 *
 * The view opens as soon as the entry has a meaning to read (the gist comes
 * first) and follows the rest through a live view. Once the word is saved, the
 * view becomes the saved word's own detail, with its language switch and
 * delete action. A lookup that fails before anything was written rejects, so
 * the host's pending dialog shows the failure with its own retry; one that fails
 * midway keeps what was written and adds the failure and a retry. Closing the
 * dialog stops the updates, not the lookup: the word is still saved, as it was
 * when closing a dialog that was waiting for a whole entry.
 */
import type {
  PluginAction,
  PluginBlock,
  PluginDetailView,
  PluginDictionaryEntry,
  PluginDocument,
  PluginView,
  PluginViewContent,
} from "@read-aware/plugin-types";
import { liveView } from "./live-view";
import type { EntryProgress } from "./lookup";
import { tr } from "./strings";
import type { DictionaryContext, SavedWord } from "./types";

type State =
  | { phase: "writing"; entry?: PluginDictionaryEntry }
  | { phase: "saved"; doc: PluginDocument<SavedWord> }
  | { phase: "failed"; entry?: PluginDictionaryEntry; error: unknown };

export type LiveEntryOptions = {
  /** Looks the word up, reporting progress, and resolves with the saved word. */
  job: (onProgress: EntryProgress) => Promise<PluginDocument<SavedWord>>;
  /** Shown as the headword until the model writes one. */
  term: string;
  /** Quoted under the entry, as the saved word's detail shows it. */
  passage?: string;
  bookTitle?: string;
  /** The saved word's detail, the view's final state. */
  savedView: (doc: PluginDocument<SavedWord>) => PluginDetailView;
  /** Shown once the word is saved, while its dialog is open. */
  savedToast?: string;
};

function errorCodeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code ? code : "ai/unknown";
}

/** What went wrong under what was written so far, with a way to go on. */
export function failureBlocks(ctx: DictionaryContext, error: unknown, retry: PluginAction["run"]): PluginBlock[] {
  return [
    { kind: "error", code: errorCodeOf(error) },
    {
      kind: "actions",
      actions: [{ id: "retry", label: tr(ctx.locale, "tryAgain"), icon: "arrow-clockwise", run: retry }],
    },
  ];
}

/**
 * Starts the lookup and resolves with the view once it has something to show:
 * the streaming entry (live), or the saved word when it was already cached.
 */
export async function liveEntryView(
  ctx: DictionaryContext,
  options: LiveEntryOptions,
): Promise<{ view: PluginView; toast?: string }> {
  let state: State = { phase: "writing" };

  const render = (): PluginViewContent => {
    if (state.phase === "saved") return options.savedView(state.doc);
    const blocks: PluginBlock[] = [];
    if (state.entry) blocks.push({ kind: "dictionary", entry: state.entry });
    if (options.passage) blocks.push({ kind: "quote", text: options.passage, caption: options.bookTitle });
    if (state.phase === "writing") {
      blocks.push({ kind: "text", text: tr(ctx.locale, "writingEntry"), variant: "caption", tone: "subtle" });
    } else {
      blocks.push(
        ...failureBlocks(ctx, state.error, async () => ({
          ...(await liveEntryView(ctx, options)),
          navigation: "replace" as const,
        })),
      );
    }
    return { kind: "detail", content: blocks };
  };
  const { live, changed, watched } = liveView(ctx, render);

  await new Promise<void>((readable) => {
    const set = (next: State) => {
      state = next;
      changed();
      if (next.phase !== "writing" || next.entry) readable();
    };
    void options
      .job((entry) => {
        if (state.phase === "writing") set({ phase: "writing", entry });
      })
      .then(
        (doc) => {
          set({ phase: "saved", doc });
          if (watched() && options.savedToast) ctx.services.ui.showToast(options.savedToast);
        },
        (error: unknown) => {
          console.warn("Dictionary: the lookup failed", error);
          set({ phase: "failed", entry: state.phase === "writing" ? state.entry : undefined, error });
        },
      );
  });
  const first = state as State;
  if (first.phase === "failed" && !first.entry) throw first.error;
  if (first.phase === "saved") return { view: options.savedView(first.doc), toast: options.savedToast };
  return { view: { ...render(), live } };
}
