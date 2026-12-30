/**
 * A dictionary dialog that shows its entry while the model writes it.
 *
 * The view opens on the word itself, or already on its meaning (the gist comes
 * first) where that is quick, and follows the rest through a live view. Once the word is saved, the
 * view becomes the saved word's own detail, with its language switch and
 * delete action. A lookup that fails before the view opened rejects, so the
 * host's pending dialog shows the failure with its own retry; one that fails
 * later keeps what was written and adds the failure and a retry. Closing the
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

/** A failure this soon (AI is not set up) is the pending dialog's to show, with its way to the settings. */
export const EARLY_MS = 250;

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
 * Starts the lookup and resolves with the view: the word whose entry is being
 * written (live), or the saved word when it was already cached.
 */
export async function liveEntryView(
  ctx: DictionaryContext,
  options: LiveEntryOptions,
): Promise<{ view: PluginView; toast?: string }> {
  let state: State = { phase: "writing" };

  const render = (): PluginViewContent => {
    if (state.phase === "saved") return options.savedView(state.doc);
    const blocks: PluginBlock[] = [];
    blocks.push({ kind: "dictionary", entry: state.entry ?? { headword: options.term, senses: [] } });
    // Not before the meaning, which would push it down.
    if (options.passage && (state.entry || state.phase === "failed"))
      blocks.push({ kind: "quote", text: options.passage, caption: options.bookTitle });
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

  let early: ReturnType<typeof setTimeout> | undefined;
  await new Promise<void>((readable) => {
    early = setTimeout(readable, EARLY_MS);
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
  clearTimeout(early);
  const first = state as State;
  if (first.phase === "failed" && !first.entry) throw first.error;
  if (first.phase === "saved") return { view: options.savedView(first.doc), toast: options.savedToast };
  return { view: { ...render(), live } };
}
