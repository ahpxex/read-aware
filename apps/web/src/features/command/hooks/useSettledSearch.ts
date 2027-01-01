import { useEffect, useState } from "react";
import { describeError, type ErrorDescription } from "@/i18n";

/** A pause in the typing before anything is asked. */
const SETTLE_MS = 150;

type Settled<T> = { query: string; found: T | null; failure: ErrorDescription | null };

/**
 * What `search` finds for `query`, asked once the typing pauses; nothing for
 * an empty one. While `pending`, the answer to the query before this one
 * stays, so the list under the typing does not come and go. `search` is asked
 * again when it changes: keep it stable. Its signal aborts once the answer is
 * no longer wanted, and `settleMs` is longer for a search that reads a lot.
 */
export function useSettledSearch<T>(
  query: string,
  search: (query: string, signal: AbortSignal) => Promise<T>,
  onFailure: (error: unknown) => void,
  settleMs = SETTLE_MS,
): { found: T | null; foundFor: string; pending: boolean; failure: ErrorDescription | null } {
  const [settled, setSettled] = useState<Settled<T> | null>(null);
  useEffect(() => {
    if (!query) {
      setSettled(null);
      return;
    }
    const wanted = new AbortController();
    const timer = window.setTimeout(() => {
      search(query, wanted.signal).then(
        (found) => {
          if (!wanted.signal.aborted) setSettled({ query, found, failure: null });
        },
        (error: unknown) => {
          if (wanted.signal.aborted) return;
          onFailure(error);
          setSettled({ query, found: null, failure: describeError(error) });
        },
      );
    }, settleMs);
    return () => {
      window.clearTimeout(timer);
      wanted.abort();
    };
  }, [query, search, onFailure, settleMs]);
  return {
    found: settled?.found ?? null,
    foundFor: settled?.query ?? "",
    pending: query !== (settled?.query ?? ""),
    failure: settled?.failure ?? null,
  };
}
