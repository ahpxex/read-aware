import { useCallback, useEffect, useState } from "react";
import type { TagSummary } from "@read-aware/core";
import { useToast } from "@read-aware/ui";
import { userDomain } from "@/domain";
import { describeError, useTranslation, type ErrorDescription } from "@/i18n";
import { createLogger } from "@/platform/logger";

const log = createLogger("shelf");

export interface TagManagerState {
  /** Every tag on the shelf with how many books carry it; null until the first read. */
  tags: TagSummary[] | null;
  loadFailure: ErrorDescription | null;
  retry(): void;
  /** The tag a rename or removal is running for. */
  busy: string | null;
  /** Rename on every book (onto an existing tag: merge); resolves false when it failed (and said so). */
  rename(from: string, to: string): Promise<boolean>;
  remove(name: string): Promise<boolean>;
}

/** The shelf's tags while the tag manager is open, following library changes. */
export function useTagManager(open: boolean): TagManagerState {
  const { t } = useTranslation("shelf");
  const { toast } = useToast();
  const [tags, setTags] = useState<TagSummary[] | null>(null);
  const [loadFailure, setLoadFailure] = useState<ErrorDescription | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!open) return;
    const library = userDomain.library;
    let active = true;
    let latest = 0;
    const load = async () => {
      const read = ++latest;
      try {
        const next = await library.queries.tags.list();
        if (!active || read !== latest) return;
        setTags(next);
        setLoadFailure(null);
      } catch (error) {
        if (!active || read !== latest) return;
        log.warn("Listing tags failed", error);
        setLoadFailure(describeError(error));
      }
    };
    // The observation's first invalidation is the initial read.
    const stop = library.events.observeInvalidation(load);
    return () => {
      active = false;
      stop();
    };
  }, [open, attempt]);

  const run = useCallback(
    async (name: string, failure: string, write: () => Promise<void>) => {
      setBusy(name);
      try {
        await write();
        return true;
      } catch (error) {
        log.error(failure, error);
        toast({ variant: "destructive", title: failure, description: describeError(error).body });
        return false;
      } finally {
        setBusy(null);
      }
    },
    [toast],
  );

  const rename = useCallback(
    (from: string, to: string) =>
      run(from, t("tagManager.renameFailed"), () => userDomain.library.commands.tags.rename(from, to)),
    [run, t],
  );
  const remove = useCallback(
    (name: string) => run(name, t("tagManager.removeFailed"), () => userDomain.library.commands.tags.remove(name)),
    [run, t],
  );

  return { tags, loadFailure, retry: () => setAttempt((value) => value + 1), busy, rename, remove };
}
