/**
 * One download at a time per activation. The run belongs to the activation,
 * not to the view that started it, so closing the progress view leaves the
 * download and import going and opening it again shows where it is.
 */
import { errorCode, type DownloadOutcome, type ZlibClient } from "./client";
import type { ZlibBook } from "./zlibrary";

export type DownloadState =
  | { phase: "downloading"; book: ZlibBook; received: number; total: number | null }
  | { phase: "importing"; book: ZlibBook; received: number; total: number | null }
  | { phase: "done"; book: ZlibBook; outcome: DownloadOutcome }
  | { phase: "cancelled"; book: ZlibBook }
  | { phase: "failed"; book: ZlibBook; code: string };

type Listener = (state: DownloadState | null) => void;

export type DownloadController = {
  state(): DownloadState | null;
  running(): boolean;
  start(book: ZlibBook): void;
  cancel(): void;
  subscribe(listener: Listener): () => void;
  dispose(): void;
};

export function createDownloadController(client: ZlibClient): DownloadController {
  let state: DownloadState | null = null;
  let abort: AbortController | null = null;
  const listeners = new Set<Listener>();
  const emit = (next: DownloadState | null) => {
    state = next;
    for (const listener of listeners) listener(state);
  };

  return {
    state: () => state,
    running: () => abort !== null,
    start(book) {
      if (abort) return;
      const controller = new AbortController();
      abort = controller;
      let received = 0;
      let total: number | null = null;
      emit({ phase: "downloading", book, received, total });
      const run = async () => {
        try {
          const outcome = await client.download(book, {
            signal: controller.signal,
            onProgress: (nextReceived, nextTotal) => {
              received = nextReceived;
              total = nextTotal;
              if (!controller.signal.aborted) emit({ phase: "downloading", book, received, total });
            },
            onImporting: () => {
              if (!controller.signal.aborted) emit({ phase: "importing", book, received, total });
            },
          });
          if (abort === controller) abort = null;
          emit({ phase: "done", book, outcome });
        } catch (error) {
          if (abort === controller) abort = null;
          const code = errorCode(error);
          if (controller.signal.aborted || code === "cancelled" || code === "plugin/cancelled")
            emit({ phase: "cancelled", book });
          else emit({ phase: "failed", book, code });
        }
      };
      void run();
    },
    cancel() {
      abort?.abort();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      abort?.abort();
      abort = null;
      listeners.clear();
    },
  };
}
