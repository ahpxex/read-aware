import { useCallback, useEffect, useRef, useState } from "react";
import { useToast } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { describeError } from "@/i18n/describe-error";
import { nativeBookStorage, type BookStorage } from "@/platform/book-storage";
import { createLogger } from "@/platform/logger";

const log = createLogger("book-storage");

type StorageState =
  | { status: "loading" }
  | { status: "ready"; storage: BookStorage }
  | { status: "failed"; error: unknown };

/** The state of book storage, kept current while books move, and its actions. */
export function useBookStorage() {
  const { t } = useTranslation("settings");
  const { toast } = useToast();
  const [state, setState] = useState<StorageState>({ status: "loading" });
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  // Counts the reads and the answers; only the last one is shown.
  const latest = useRef(0);
  const mounted = useRef(false);

  const refresh = useCallback(async () => {
    const request = ++latest.current;
    const current = () => mounted.current && request === latest.current;
    try {
      const storage = await nativeBookStorage.read();
      if (current()) setState({ status: "ready", storage });
    } catch (error) {
      log.error("Reading the book storage state failed", error);
      if (current()) setState({ status: "failed", error });
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    const watching = nativeBookStorage
      .watch(() => void refresh())
      .catch((error) => {
        log.error("Watching the book storage state failed", error);
        return undefined;
      });
    void refresh();
    return () => {
      mounted.current = false;
      void watching
        .then((stop) => stop?.())
        .catch((error) => log.warn("Releasing the book storage subscription failed", error));
    };
  }, [revision, refresh]);

  const act = async (action: () => Promise<BookStorage | null | void>, fallback: string) => {
    if (busy) return;
    setBusy(true);
    const before = latest.current;
    try {
      const storage = await action();
      if (storage && mounted.current) {
        // A change announced while the action ran may be newer than its answer:
        // a few small books have moved before the answer to the choice is here.
        const overtaken = latest.current !== before;
        latest.current += 1;
        setState({ status: "ready", storage });
        if (overtaken) void refresh();
      }
    } catch (error) {
      log.error("A book storage action failed", error);
      if (mounted.current)
        toast({
          variant: "destructive",
          title: t("dataSync.noticeError"),
          description: describeError(error, { fallback }).body,
        });
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const changeFailed = t("dataSync.bookFiles.changeFailed");

  return {
    state,
    busy,
    retry: () => setRevision((value) => value + 1),
    choose: () => act(() => nativeBookStorage.choose(t("dataSync.bookFiles.chooseTitle")), changeFailed),
    returnToLibrary: () => act(nativeBookStorage.useLibrary, changeFailed),
    pause: (paused: boolean) => act(() => nativeBookStorage.pause(paused), changeFailed),
    giveUp: () => act(nativeBookStorage.giveUp, changeFailed),
    reveal: () => act(nativeBookStorage.reveal, t("dataSync.dataLocation.revealFailed")),
  };
}
