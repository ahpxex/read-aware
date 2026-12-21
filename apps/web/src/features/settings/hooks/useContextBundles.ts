import { useEffect, useMemo, useRef, useState } from "react";
import { useToast } from "@read-aware/ui";
import {
  errorCode,
  type ContextBundleHistoryPage,
  type ContextBundleHistoryQuery,
  type ContextBundleKind,
  type ContextBundleSelector,
} from "@read-aware/core";
import { useTranslation } from "@/i18n";
import { describeError } from "@/i18n/describe-error";
import { createLogger } from "@/platform/logger";
import { isMobileOS, isTauri } from "@/platform/environment";
import { userDomain } from "@/domain";
import { listLibraryBooks } from "@/features/library/lib/library-db";
import { createResourceOwner } from "@/services/resources";
import type { ResourceOwner } from "@/services/resource-owner";
import {
  contextBundleRecipeListsScopes,
  contextBundleScopeChoices,
  contextBundleSelectorFor,
  defaultContextBundleScope,
  summarizeContextBundle,
} from "../lib/context-bundle-settings";

const log = createLogger("context-bundle-settings");
const HISTORY_LIMIT = 20;

type ScopeBook = { id: string; title: string };
type ScopeThread = { id: string; title?: string };
const NO_BOOKS: ScopeBook[] = [];
const NO_THREADS: ScopeThread[] = [];

/** The product UI acts as the user with the host's full grants through the same gate as plugins and the Agent. */
export const contextBundleSettingsHost = {
  supported: () => isTauri() && !isMobileOS(),
  books: async (): Promise<ScopeBook[]> =>
    (await listLibraryBooks()).map((book) => ({ id: book.id, title: book.title })),
  threads: (): Promise<ScopeThread[]> => userDomain.conversations.queries.listThreads(),
  capture: (selector: ContextBundleSelector, signal: AbortSignal) =>
    userDomain.memory.commands.context.capture(selector, signal),
  history: (query: ContextBundleHistoryQuery, signal: AbortSignal) =>
    userDomain.memory.queries.context.history(query, signal),
  export: (query: ContextBundleSelector & { version: string }, owner: ResourceOwner, signal: AbortSignal) =>
    userDomain.memory.queries.context.export(query, owner, signal),
  createOwner: (): ResourceOwner => createResourceOwner(),
};

type ContextBundleScopeSourcesState =
  | { status: "loading" }
  | { status: "ready"; books: ScopeBook[]; threads: ScopeThread[] }
  | { status: "failed"; error: unknown };

/** What the settings page shows of the scope lists: loading, read, or the failure to retry. */
export type ContextBundleScopeListState =
  | { status: "loading" }
  | { status: "ready" }
  | { status: "failed"; error: unknown };

export type ContextBundleHistoryState =
  | { status: "unsupported" }
  | { status: "idle" }
  | { status: "loading" }
  /** `page.items` holds every version loaded so far; the rest of `page` is the latest page's cursor. */
  | { status: "ready"; page: ContextBundleHistoryPage; loadingMore: boolean }
  | { status: "failed"; error: unknown };

export function useContextBundles() {
  const { t } = useTranslation("settings");
  const { toast } = useToast();
  const supported = contextBundleSettingsHost.supported();
  const [recipe, setRecipeState] = useState<ContextBundleKind>("user_profile_context");
  const [scope, setScopeState] = useState("user");
  const [scopeSources, setScopeSources] = useState<ContextBundleScopeSourcesState>({ status: "loading" });
  const [scopeRevision, setScopeRevision] = useState(0);
  const [history, setHistory] = useState<ContextBundleHistoryState>(
    supported ? { status: "idle" } : { status: "unsupported" },
  );
  const [busy, setBusy] = useState<"capture" | `save:${string}` | null>(null);
  const [revision, setRevision] = useState(0);
  const lifetime = useRef<AbortController | null>(null);
  const owner = useRef<ResourceOwner | null>(null);
  const active = useRef(false);
  /** The current selector's history reads; replaced (and aborted) when the selector changes. */
  const historyRead = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => {
      controller.abort();
      const retired = owner.current;
      owner.current = null;
      if (retired) void retired.dispose().catch((error) => log.warn("Context bundle resource cleanup failed", error));
    };
  }, [supported]);

  // The books and conversations a recipe can be scoped to. A failed read is
  // the failure, with a retry: never an empty list, which would claim there
  // is nothing to scope to.
  useEffect(() => {
    if (!supported) return;
    let stale = false;
    setScopeSources({ status: "loading" });
    void Promise.all([contextBundleSettingsHost.books(), contextBundleSettingsHost.threads()]).then(
      ([books, threads]) => {
        if (!stale) setScopeSources({ status: "ready", books, threads });
      },
      (error) => {
        log.error("Listing context bundle scopes failed", error);
        if (!stale) setScopeSources({ status: "failed", error });
      },
    );
    return () => {
      stale = true;
    };
  }, [supported, scopeRevision]);

  const books = scopeSources.status === "ready" ? scopeSources.books : NO_BOOKS;
  const threads = scopeSources.status === "ready" ? scopeSources.threads : NO_THREADS;
  const choices = useMemo(() => contextBundleScopeChoices(recipe, books, threads), [recipe, books, threads]);
  const effectiveScope = defaultContextBundleScope(choices, scope);
  const selector = useMemo(
    () => contextBundleSelectorFor(recipe, effectiveScope, choices),
    [recipe, effectiveScope, choices],
  );
  const selectorKey = selector ? JSON.stringify(selector) : "";

  useEffect(() => {
    if (!supported) return;
    if (!selector) {
      setHistory({ status: "idle" });
      return;
    }
    const controller = new AbortController();
    historyRead.current = controller;
    const parent = lifetime.current;
    const signal = parent ? AbortSignal.any([parent.signal, controller.signal]) : controller.signal;
    setHistory({ status: "loading" });
    void contextBundleSettingsHost.history({ ...selector, limit: HISTORY_LIMIT }, signal).then(
      (page) => {
        if (!signal.aborted) setHistory({ status: "ready", page, loadingMore: false });
      },
      (error) => {
        if (signal.aborted) return;
        log.error("Loading context bundle history failed", error);
        setHistory({ status: "failed", error });
      },
    );
    return () => {
      controller.abort();
    };
    // The selector's identity is its serialized form; revision forces a reload after publication.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supported, selectorKey, revision]);

  /**
   * The next page of versions, pinned to the first page's revision so the list
   * never mixes two histories. A capture in between changes the revision; the
   * read then fails with memory/conflict and the list restarts from the top.
   */
  const loadMore = () => {
    const read = historyRead.current;
    const parent = lifetime.current;
    if (!selector || !read || read.signal.aborted || !parent || history.status !== "ready") return;
    const { page, loadingMore } = history;
    if (loadingMore || page.nextOffset === null) return;
    const signal = AbortSignal.any([parent.signal, read.signal]);
    setHistory({ status: "ready", page, loadingMore: true });
    void contextBundleSettingsHost
      .history({ ...selector, limit: HISTORY_LIMIT, offset: page.nextOffset, expectedRevision: page.revision }, signal)
      .then(
        (next) => {
          if (signal.aborted) return;
          setHistory({ status: "ready", page: { ...next, items: [...page.items, ...next.items] }, loadingMore: false });
        },
        (error) => {
          if (signal.aborted) return;
          if (errorCode(error) === "memory/conflict") {
            setRevision((value) => value + 1);
            return;
          }
          log.error("Loading more context bundle versions failed", error);
          setHistory({ status: "ready", page, loadingMore: false });
          toast({
            variant: "destructive",
            title: t("dataSync.noticeError"),
            description: describeError(error, { fallback: t("dataSync.contextBundles.loadFailed") }).body,
          });
        },
      );
  };

  const run = async (
    kind: "capture" | `save:${string}`,
    work: (signal: AbortSignal) => Promise<void>,
    failure: string,
  ) => {
    const parent = lifetime.current;
    if (!supported || !selector || active.current || !parent || parent.signal.aborted) return;
    active.current = true;
    setBusy(kind);
    try {
      await work(parent.signal);
    } catch (error) {
      log.error(`Context bundle ${kind.split(":")[0]} failed`, error);
      if (!parent.signal.aborted)
        toast({
          variant: "destructive",
          title: t("dataSync.noticeError"),
          description: describeError(error, { fallback: failure }).body,
        });
    } finally {
      active.current = false;
      if (!parent.signal.aborted) setBusy(null);
    }
  };

  const capture = () =>
    run(
      "capture",
      async (signal) => {
        const result = await contextBundleSettingsHost.capture(selector!, signal);
        if (signal.aborted) return;
        const summary = summarizeContextBundle(result.bundle);
        setRevision((value) => value + 1);
        toast({
          variant: "success",
          title: t("dataSync.noticeDone"),
          description: result.changed
            ? t("dataSync.contextBundles.captured", {
                version: summary.version,
                items: t("dataSync.contextBundles.items", { count: summary.items }),
                omitted: t("dataSync.contextBundles.omitted", { count: summary.omitted }),
              })
            : t("dataSync.contextBundles.unchanged", { version: summary.version }),
        });
      },
      t("dataSync.contextBundles.captureFailed"),
    );

  const save = (version: string) =>
    run(
      `save:${version}`,
      async (signal) => {
        const resources = owner.current ?? (owner.current = contextBundleSettingsHost.createOwner());
        const ref = await contextBundleSettingsHost.export({ ...selector!, version }, resources, signal);
        try {
          const { saved } = await resources.save(ref.id, undefined, signal);
          if (saved && !signal.aborted)
            toast({
              variant: "success",
              title: t("dataSync.noticeDone"),
              description: t("dataSync.contextBundles.saved", { name: ref.name }),
            });
        } finally {
          // The sealed handle is single-use here; the saved file, if any, is already the user's copy.
          await resources.release(ref.id).catch((error) => log.warn("Context bundle handle release failed", error));
        }
      },
      t("dataSync.contextBundles.saveFailed"),
    );

  const scopeList: ContextBundleScopeListState =
    !contextBundleRecipeListsScopes(recipe) || scopeSources.status === "ready" ? { status: "ready" } : scopeSources;

  return {
    supported,
    recipe,
    scope: effectiveScope,
    choices,
    /** The book and conversation lists, as far as this recipe's scopes depend on them. */
    scopeList,
    retryScopes: () => setScopeRevision((value) => value + 1),
    selector,
    history,
    busy,
    setRecipe: (kind: ContextBundleKind) => {
      setRecipeState(kind);
      setScopeState(defaultContextBundleScope(contextBundleScopeChoices(kind, books, threads), scope));
    },
    setScope: setScopeState,
    capture,
    save,
    loadMore,
    retry: () => setRevision((value) => value + 1),
  };
}
