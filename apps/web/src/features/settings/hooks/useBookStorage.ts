import { useEffect, useRef, useState } from "react";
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
  // An action's answer is newer than any read that began before it.
  const latest = useRef(0);
  const mounted = useRef(false);

  useEffect(() => {
    let disposed = false;
    mounted.current = true;
    const refresh = async () => {
      const request = ++latest.current;
      try {
        const storage = await nativeBookStorage.read();
        if (!disposed && request === latest.current) setState({ status: "ready", storage });
      } catch (error) {
        log.error("Reading the book storage state failed", error);
        if (!disposed && request === latest.current) setState({ status: "failed", error });
      }
    };
    const watching = nativeBookStorage
      .watch(() => void refresh())
      .catch((error) => {
        log.error("Watching the book storage state failed", error);
        return undefined;
      });
    void refresh();
    return () => {
      disposed = true;
      mounted.current = false;
      void watching
        .then((stop) => stop?.())
        .catch((error) => log.warn("Releasing the book storage subscription failed", error));
    };
  }, [revision]);

  const act = async (action: () => Promise<BookStorage | null | void>, fallback: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const storage = await action();
      if (storage && mounted.current) {
        latest.current += 1;
        setState({ status: "ready", storage });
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
