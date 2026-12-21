import { useCallback, useEffect, useRef, useState } from "react";
import { tagKey, type BookMetadataRecord, type TagSummary } from "@read-aware/core";
import { useToast } from "@read-aware/ui";
import { userDomain } from "@/domain";
import { describeError, useTranslation, type ErrorDescription } from "@/i18n";
import { createLogger } from "@/platform/logger";

const log = createLogger("shelf");

export interface BookMetadataState {
  /** The resolved metadata; null while loading or when the read failed. */
  record: BookMetadataRecord | null;
  loading: boolean;
  loadFailure: ErrorDescription | null;
  retry(): void;
  /** Every tag on the shelf, offered while tagging. */
  tagSuggestions: string[];
  saving: boolean;
  /** Set (null = explicitly empty) and reset the user's values; resolves false when saving failed. */
  saveFields(change: { fields?: Record<string, unknown>; reset?: string[] }): Promise<boolean>;
  setRating(rating: number | null): void;
  setTags(tags: string[]): void;
  /** The provider a lookup is running with, if any. */
  lookingUp: string | null;
  /** Look the book up with a metadata provider; what it finds shows as that provider's values. */
  lookUp(pluginId: string, providerName: string): void;
}

type LookUp = (pluginId: string, bookId: string) => Promise<number>;

/**
 * A book's descriptive metadata, tags and rating while its details are open
 * (docs/features/book-metadata.md). Reads follow library invalidations, so a
 * provider or an extraction landing meanwhile shows at once; a failed write
 * keeps the last read and says so.
 */
export function useBookMetadata(bookId: string, open: boolean, runLookUp?: LookUp): BookMetadataState {
  const { t } = useTranslation("shelf");
  const { toast } = useToast();
  const [record, setRecord] = useState<BookMetadataRecord | null>(null);
  // The last record the store gave: what a refused rating or tag change goes
  // back to at once, whether or not the read that follows succeeds.
  const stored = useRef<BookMetadataRecord | null>(null);
  const accept = useCallback((next: BookMetadataRecord | null) => {
    stored.current = next;
    setRecord(next);
  }, []);
  const [tags, setTagSummaries] = useState<TagSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadFailure, setLoadFailure] = useState<ErrorDescription | null>(null);
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [lookingUp, setLookingUp] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const library = userDomain.library;
    let active = true;
    let latest = 0;
    const load = async () => {
      const read = ++latest;
      const current = () => active && read === latest;
      try {
        const [next, summaries] = await Promise.all([
          library.queries.books.getMetadata(bookId),
          library.queries.tags.list(),
        ]);
        if (!current()) return;
        accept(next);
        setTagSummaries(summaries);
        setLoadFailure(null);
      } catch (error) {
        if (!current()) return;
        log.warn("Reading a book's metadata failed", error);
        setLoadFailure(describeError(error));
      } finally {
        if (current()) setLoading(false);
      }
    };
    setLoading(true);
    // The observation's first invalidation is the initial read.
    const stop = library.events.observeInvalidation(load);
    return () => {
      active = false;
      stop();
    };
  }, [accept, bookId, open, attempt]);

  const fail = useCallback(
    (title: string, error: unknown) => {
      log.error(title, error);
      toast({ variant: "destructive", title, description: describeError(error).body });
    },
    [toast],
  );

  const saveFields = useCallback(
    async (change: { fields?: Record<string, unknown>; reset?: string[] }) => {
      setSaving(true);
      try {
        const next = await userDomain.library.commands.books.editFields(bookId, change);
        if (next) accept(next);
        return true;
      } catch (error) {
        fail(t("metadata.saveFailed"), error);
        return false;
      } finally {
        setSaving(false);
      }
    },
    [accept, bookId, fail, t],
  );

  const setRating = useCallback(
    (rating: number | null) => {
      setRecord((current) => (current ? { ...current, rating } : current));
      userDomain.library.commands.books.rate(bookId, rating).catch((error: unknown) => {
        fail(t("metadata.ratingFailed"), error);
        setRecord(stored.current);
        // A change that did land meanwhile shows once read again.
        setAttempt((value) => value + 1);
      });
    },
    [bookId, fail, t],
  );

  const setTags = useCallback(
    (next: string[]) => {
      const before = record?.tags ?? [];
      const keys = new Set(next.map(tagKey));
      const add = next.filter((name) => !before.some((old) => tagKey(old) === tagKey(name)));
      const remove = before.filter((name) => !keys.has(tagKey(name)));
      if (!add.length && !remove.length) return;
      setRecord((current) => (current ? { ...current, tags: next } : current));
      userDomain.library.commands.books.changeTags([bookId], { add, remove }).catch((error: unknown) => {
        fail(t("metadata.tagsFailed"), error);
        setRecord(stored.current);
        setAttempt((value) => value + 1);
      });
    },
    [bookId, fail, record?.tags, t],
  );

  const lookUp = useCallback(
    (pluginId: string, providerName: string) => {
      if (!runLookUp) return;
      setLookingUp(pluginId);
      runLookUp(pluginId, bookId)
        .then((found) => {
          if (found === 0) toast({ description: t("metadata.lookUpEmpty", { name: providerName }) });
        })
        .catch((error: unknown) => fail(t("metadata.lookUpFailed", { name: providerName }), error))
        .finally(() => setLookingUp(null));
    },
    [bookId, fail, runLookUp, t, toast],
  );

  return {
    lookingUp,
    lookUp,
    record,
    loading,
    loadFailure,
    retry: () => setAttempt((value) => value + 1),
    tagSuggestions: tags.map((tag) => tag.name),
    saving,
    saveFields,
    setRating,
    setTags,
  };
}
