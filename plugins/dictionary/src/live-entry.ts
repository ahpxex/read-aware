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
  PluginBlock,
  PluginDetailView,
  PluginDictionaryEntry,
  PluginDocument,
  PluginView,
  PluginViewContent,
} from "@read-aware/plugin-types";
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

export function errorCodeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code ? code : "ai/unknown";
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
  const listeners = new Set<() => void>();
  const set = (next: State) => {
    state = next;
    for (const listener of [...listeners]) listener();
  };
  let returned = false;
  let visible = 0;

  void options
    .job((entry) => {
      if (state.phase === "writing") set({ phase: "writing", entry });
    })
    .then(
      (doc) => {
        set({ phase: "saved", doc });
        if (returned && visible > 0 && options.savedToast) ctx.services.ui.showToast(options.savedToast);
      },
      (error: unknown) => {
        console.warn("Dictionary: the lookup failed", error);
        set({ phase: "failed", entry: state.phase === "writing" ? state.entry : undefined, error });
      },
    );

  await new Promise<void>((resolve) => {
    const settle = () => {
      if (state.phase === "writing" && !state.entry) return;
      listeners.delete(settle);
      resolve();
    };
    listeners.add(settle);
    settle();
  });
  const first = state as State;
  if (first.phase === "failed" && !first.entry) throw first.error;
  returned = true;
  if (first.phase === "saved") return { view: options.savedView(first.doc), toast: options.savedToast };

  const render = (): PluginViewContent => {
    if (state.phase === "saved") return options.savedView(state.doc);
    const blocks: PluginBlock[] = [];
    if (state.entry) blocks.push({ kind: "dictionary", entry: state.entry });
    if (options.passage) blocks.push({ kind: "quote", text: options.passage, caption: options.bookTitle });
    if (state.phase === "writing") {
      blocks.push({ kind: "text", text: tr(ctx.locale, "writingEntry"), variant: "caption", tone: "subtle" });
    } else {
      blocks.push({ kind: "error", code: errorCodeOf(state.error) });
      blocks.push({
        kind: "actions",
        actions: [
          {
            id: "retry",
            label: tr(ctx.locale, "tryAgain"),
            icon: "arrow-clockwise",
            run: async () => ({ ...(await liveEntryView(ctx, options)), navigation: "replace" as const }),
          },
        ],
      });
    }
    return { kind: "detail", content: blocks };
  };

  return {
    view: {
      ...render(),
      live: {
        subscribe(channel) {
          let revision = 0;
          let active = true;
          let sending = false;
          let changed = false;
          // Coalesced: at most one update in flight, then the latest state.
          const publish = async () => {
            if (sending) {
              changed = true;
              return;
            }
            sending = true;
            try {
              do {
                changed = false;
                const receipt = await ctx.services.ui.publishView(channel, { revision: ++revision, view: render() });
                if (receipt.status !== "applied") active = false;
              } while (changed && active);
            } catch (error) {
              active = false;
              console.warn("Dictionary: updating the entry failed", error);
            } finally {
              sending = false;
            }
          };
          const listener = () => {
            // publish() catches and logs its own failures.
            if (active) void publish();
          };
          listeners.add(listener);
          visible++;
          // Each subscription starts with the current snapshot.
          void publish();
          return {
            dispose() {
              active = false;
              listeners.delete(listener);
              visible--;
            },
          };
        },
      },
    },
  };
}
