import { AppError, canUseContribution, type ContributionId } from "@read-aware/core";
import type { DomainActor } from "@/platform/domain-actor";
import { registerSyncTransport } from "@/platform/sync/transport-registry";
import { pluginObjectAccessDenied, runFenced } from "@/domain/plugin-object-access";
import {
  invalidInput,
  normalizeCommand,
  normalizeComposerAction,
  normalizeContextAction,
  normalizeHeaderAction,
  normalizeSelectionAction,
  normalizeUriHandler,
  requireCallback,
  requireId,
  requireStrictId,
} from "@/features/plugins/lib/contribution-input";
import { lookUpBookMetadata } from "@/features/plugins/lib/metadata-lookup";
import { normalizePageContent, normalizePageNotes } from "@/features/plugins/lib/page-content";
import { assertToolApproval } from "@/features/plugins/lib/plugin-tool-approval";
import {
  contributionKey,
  type ContributionBrand,
  type PluginActionRegistration,
  type PluginBlockInput,
  type PluginContext,
  type PluginHeaderAction,
} from "@/features/plugins/lib/plugin-types";
import { pluginUriRegistry } from "@/features/plugins/lib/plugin-uri";
import { normalizeReaderMode } from "@/features/plugins/lib/reader-mode";
import {
  normalizeBlock,
  normalizeBookLabels,
  normalizeContentsLabels,
  normalizeLabel,
  normalizeLabels,
  normalizeReaderStatusItem,
  normalizeSearchResults,
  normalizeSearchSource,
  normalizeShelfFacet,
  normalizeShelfGroups,
} from "@/features/plugins/lib/surface-contributions";
import { consumePluginResult } from "@/features/plugins/runtime/plugin-result";
import {
  registerThemeContribution,
  registerSettingsPageContribution,
  registerBlockContribution,
  registerBookLabelsContribution,
  registerCommandContribution,
  registerComposerActionContribution,
  registerContentsLabelsContribution,
  registerContextActionContribution,
  registerAgentContextProviderContribution,
  registerAgentRetrievalProviderContribution,
  registerHeaderActionContribution,
  registerPageContentContribution,
  registerReaderModeContribution,
  registerReaderStatusContribution,
  registerSearchSourceContribution,
  registerSelectionActionContribution,
  registerSettingsOptionsContribution,
  registerShelfFacetContribution,
  registerToolContribution,
  registerMemoryCandidateProviderContribution,
} from "@/features/plugins/state/contributions";
import type { HostActionRegistration } from "@/features/plugins/state/interactive-contribution-registry";
import { resolvePluginBookCards } from "../plugin-book-cards";
import { releasePluginCallbacks } from "../plugin-callback-wire";
import { registerPluginContentProvider } from "../plugin-content-provider";
import { registerPluginMetadataProvider } from "../plugin-metadata-provider";
import { prepareRuntimeTheme, readerThemeBases } from "../plugin-runtime-theme";
import { registerPluginVoiceProvider } from "../plugin-voice-provider";
import type { PluginActorKit } from "./kit";

type Granted<K extends keyof PluginContext["contributions"]> = NonNullable<PluginContext["contributions"][K]>;

/** Contribution points: every registration is branded with the plugin and tracked for retirement. */
export function contributionsFacet(kit: PluginActorKit, self: () => PluginContext): PluginContext["contributions"] {
  const {
    manifest,
    grantedBookAccess,
    permissions,
    lifecycle,
    objectAccess,
    handedBooks,
    assertBookScope,
    scopedRead,
    resources,
    domain,
    trackContribution,
    trackAction,
    brand,
  } = kit;

  const branded = (id: string): ContributionBrand => ({ ...brand, key: contributionKey(manifest.id, id) });
  /** A contribution point the plugin's permissions open to it, or nothing at all. */
  const granted = <K extends ContributionId & keyof PluginContext["contributions"]>(
    point: K,
    build: () => Granted<K>,
  ): Granted<K> | undefined => (canUseContribution(point, permissions) ? build() : undefined);
  /** A plugin given some books hears of no others: `run`, for input about books it was given. */
  const forItsBooks = <I, R>(
    run: (input: I) => R,
    booksOf: (input: I) => Array<string | undefined>,
  ): ((input: I) => R) =>
    objectAccess.restricted
      ? (input) => {
          for (const bookId of booksOf(input)) if (bookId !== undefined) assertBookScope(bookId);
          return run(input);
        }
      : run;
  /** What a plugin answers about one book, checked; dropped when the book it was given changed meanwhile. */
  const answerAbout = <T, R>(
    bookId: string,
    operation: string,
    ask: () => T | Promise<T>,
    check: (answer: T) => R,
  ): Promise<R> => {
    const answer = async () => ask();
    return consumePluginResult(objectAccess.restricted ? scopedRead(bookId, operation, answer) : answer(), check);
  };
  const itsBooks = (bookIds: string[]): string[] =>
    objectAccess.restricted ? objectAccess.filterBooks(bookIds.map((id) => ({ id }))).map(({ id }) => id) : bookIds;

  /** What a plugin may hear of the page its block stands on: its own books, and of the filter only what says nothing of others. */
  const readsLibrary = permissions.has("library:read") && !objectAccess.restricted;
  const itsPart = (input: PluginBlockInput): PluginBlockInput => ({
    ...input,
    ...(input.books && { books: itsBooks(input.books) }),
    ...(input.scope && {
      scope: {
        ...input.scope,
        selected: itsBooks(input.scope.selected),
        filter: readsLibrary
          ? input.scope.filter
          : Object.fromEntries(
              Object.entries(input.scope.filter).filter(
                ([grouping]) =>
                  grouping !== "author" && (!grouping.includes(":") || grouping.startsWith(`${manifest.id}:`)),
              ),
            ),
      },
    }),
  });

  /** A plugin that may not read the library acts on the books the reader handed it, whatever other ids it has come by. */
  const assertHanded = (bookId: string, operation: string): void => {
    if (permissions.has("library:read") || permissions.has("library:write") || handedBooks.has(bookId)) return;
    throw pluginObjectAccessDenied(`${operation} for a book the reader did not choose`);
  };

  /** What the Agent asks a plugin about one book, or about all of them (`null`), which only a plugin given every book answers. */
  const inItsScope = <T>(bookId: string | null, operation: string, ask: () => Promise<T>): Promise<T> => {
    if (!objectAccess.restricted) return ask();
    if (bookId === null) return Promise.reject(pluginObjectAccessDenied(`${operation} global scope`));
    return scopedRead(bookId, operation, ask);
  };
  /** The grant the Agent checks again when it calls on a plugin given some books. */
  const agentBookGrant = objectAccess.restricted
    ? { bookAccess: grantedBookAccess, assertBookAccess: assertBookScope }
    : {};

  /** The points whose contributions carry a state: checked, then registered under the plugin's name. */
  const stateful = <T extends { id: string }>(
    normalize: (input: T) => T,
    register: (item: T & ContributionBrand, source: DomainActor) => HostActionRegistration,
    bind: (item: T) => Partial<T> = () => ({}),
  ): { register(input: T): PluginActionRegistration } => ({
    register: (input) => {
      const item = normalize(input);
      return trackAction((source) => register({ ...item, ...bind(item), ...branded(item.id) }, source));
    },
  });

  return {
    settingsPage: {
      register: (page) => {
        const view = requireCallback(page?.view, "Settings page view()");
        return trackContribution((source) =>
          registerSettingsPageContribution({ ...branded("settings"), view }, source),
        );
      },
    },
    themes: granted("themes", () => ({
      readerBases: () => lifecycle.read("themes.readerBases", async () => readerThemeBases(), lifecycle.signal),
      register: async (input) => {
        const prepared = await prepareRuntimeTheme(input, manifest, lifecycle, resources);
        return trackContribution((source) => {
          const background = prepared.background;
          const url = background ? URL.createObjectURL(background.blob) : undefined;
          try {
            const registration = registerThemeContribution(
              {
                ...prepared.theme,
                ...branded(prepared.theme.id),
                readerBackground:
                  background && url ? { url, opacity: background.opacity, dim: background.dim } : undefined,
              },
              source,
            );
            return {
              dispose: (origin) => {
                registration.dispose(origin);
                if (url) URL.revokeObjectURL(url);
              },
            };
          } catch (error) {
            if (url) URL.revokeObjectURL(url);
            throw error;
          }
        });
      },
    })),
    uriHandlers: stateful(normalizeUriHandler, pluginUriRegistry.register),
    selectionActions: stateful(normalizeSelectionAction, registerSelectionActionContribution, ({ run, glance }) => {
      // `run` is told of words the reader chose it on; `glance` of everything they select, as a plugin that
      // may read along is (`reading.queries.session`). It takes the same consent.
      if (glance && !permissions.has("reading:read"))
        throw new AppError("plugin/permission-denied", "Selection action glance() requires reading:read");
      return {
        run: forItsBooks(run, (input) => [input.book.id, input.range?.bookId]),
        // Nobody chose it on these words: of a book the plugin was not given it is not told, and says nothing.
        ...(glance && {
          glance: (input) => {
            const bookIds = [input.book.id, ...(input.range ? [input.range.bookId] : [])];
            return itsBooks(bookIds).length === bookIds.length ? glance(input) : null;
          },
        }),
      };
    }),
    headerActions: stateful(normalizeHeaderAction, registerHeaderActionContribution, ({ view }) => ({
      view: forItsBooks(view, (input) => [input.book?.id]),
    })),
    contextActions: stateful(normalizeContextAction, registerContextActionContribution, ({ run }) => ({
      run: forItsBooks(
        // Of several selected books it is told of those it was given; of none of them, that it may not.
        (input) => {
          if (input.surface === "book") handedBooks.add(input.book.id);
          if (input.surface !== "books") return run(input);
          const its = new Set(itsBooks(input.books.map((book) => book.id)));
          for (const id of its) handedBooks.add(id);
          return run({ ...input, books: input.books.filter((book) => its.has(book.id)) });
        },
        (input) => {
          if (input.surface === "book") return [input.book.id];
          if (input.surface === "books") {
            const ids = input.books.map((book) => book.id);
            return itsBooks(ids).length ? [] : ids;
          }
          return [];
        },
      ),
    })),
    composerActions: stateful(normalizeComposerAction, registerComposerActionContribution, ({ run }) => ({
      run: forItsBooks(run, (input) => [input.book?.id]),
    })),
    commands: stateful(normalizeCommand, registerCommandContribution),
    readerStatus: granted("readerStatus", () =>
      stateful(normalizeReaderStatusItem, registerReaderStatusContribution, ({ provide }) => ({
        provide: (input) => answerAbout(input.book.id, "reader status", () => provide(input), normalizeLabel),
      })),
    ),
    contentsLabels: granted("contentsLabels", () =>
      stateful(normalizeContentsLabels, registerContentsLabelsContribution, ({ provide }) => ({
        provide: (input) =>
          answerAbout(
            input.book.id,
            "contents labels",
            () => provide(input),
            (labels) =>
              normalizeLabels(
                labels,
                input.entries.map(({ id }) => id),
              ),
          ),
      })),
    ),
    bookLabels: stateful(normalizeBookLabels, registerBookLabelsContribution, ({ provide }) => ({
      provide: async (input) => {
        const bookIds = itsBooks(input.bookIds);
        return bookIds.length
          ? consumePluginResult(provide({ bookIds }), (labels) => normalizeLabels(labels, bookIds))
          : {};
      },
    })),
    shelfFacets: stateful(normalizeShelfFacet, registerShelfFacetContribution, ({ provide }) => ({
      provide: async (input) => {
        const bookIds = itsBooks(input.bookIds);
        return consumePluginResult(provide({ bookIds }), (groups) => normalizeShelfGroups(groups, bookIds));
      },
    })),
    searchSources: granted("searchSources", () =>
      stateful(normalizeSearchSource, registerSearchSourceContribution, ({ search }) => ({
        search: (input) => consumePluginResult(search(input), (found) => normalizeSearchResults(found, input.limit)),
      })),
    ),
    blocks: {
      register: (input) => {
        const block = normalizeBlock(input, manifest.blocks);
        return trackAction((source) =>
          registerBlockContribution(
            {
              ...block,
              // On the page of a book the plugin was not given it has nothing to say.
              view: (input) => (input.book && !itsBooks([input.book.id]).length ? null : block.view(itsPart(input))),
              ...branded(block.id),
            },
            source,
          ),
        );
      },
    },
    settingsOptions: {
      register: (fieldId, provider) => {
        const id = String(fieldId);
        const declared = manifest.settings?.find((field) => field.id === id);
        if (!declared || declared.kind !== "select" || declared.dynamicOptions !== true) {
          throw invalidInput(`settings field "${id}" is not declared as a dynamicOptions select in manifest.settings`);
        }
        requireCallback(provider, "settingsOptions provider");
        return trackContribution((source) =>
          registerSettingsOptionsContribution(
            {
              key: contributionKey(manifest.id, `settings-options.${id}`),
              pluginId: manifest.id,
              fieldId: id,
              resolve: (values) => Promise.resolve(provider(values)),
            },
            source,
          ),
        );
      },
    },
    voiceProviders: {
      register: (provider) =>
        trackContribution((source) => registerPluginVoiceProvider(provider, brand, lifecycle, source)),
    },
    contentProviders: {
      register: (provider) =>
        trackContribution((source) => registerPluginContentProvider(manifest.id, provider, lifecycle.signal, source)),
    },
    metadataProviders: granted("metadataProviders", () => ({
      register: (provider) =>
        trackContribution((source) =>
          registerPluginMetadataProvider(
            manifest.id,
            provider,
            lifecycle.signal,
            (bookId) => objectAccess.assertBook(bookId, "contributions.metadataProviders.lookup"),
            source,
          ),
        ),
      lookUp: async (bookId, options) => {
        const operation = "contributions.metadataProviders.lookUp";
        assertHanded(bookId, operation);
        return scopedRead(bookId, operation, (signal) => lookUpBookMetadata(manifest.id, bookId, signal), options);
      },
    })),
    readerModes: granted("readerModes", () => ({
      register: (input) => {
        const mode = normalizeReaderMode(input);
        return trackContribution((source) => registerReaderModeContribution({ ...mode, ...branded(mode.id) }, source));
      },
    })),
    pageContents: granted("pageContents", () => ({
      register: (input) => {
        const content = normalizePageContent(input);
        const brandOfContent = branded(content.id);
        const options = content.options as PluginHeaderAction["view"] | undefined;
        return trackAction((source) => {
          const registration = registerPageContentContribution(
            {
              ...content,
              provide: (request) =>
                answerAbout(
                  request.book.id,
                  "page content",
                  () => content.provide(request),
                  (notes) => normalizePageNotes(notes, request.passages),
                ),
              ...brandOfContent,
            },
            source,
          );
          // Its button in the reader's header is arranged like any other.
          const id = `page.${content.id}`;
          const button = registerHeaderActionContribution(
            {
              id,
              surface: "reader",
              presentation: "popup",
              title: content.title,
              ...(content.icon ? { icon: content.icon } : {}),
              ...(content.state ? { state: content.state } : {}),
              view: options ? forItsBooks(options, ({ book }) => [book?.id]) : () => ({ kind: "blocks", blocks: [] }),
              ...branded(id),
              pageContent: brandOfContent.key,
            },
            source,
          );
          return {
            dispose: (origin) => {
              button.dispose(origin);
              registration.dispose(origin);
            },
            updateState: async (state, origin) => {
              await button.updateState(state, origin);
              return registration.updateState(state, origin);
            },
          };
        });
      },
    })),
    agentTools: granted("agentTools", () => ({
      register: (tool) => {
        requireId(tool?.name, "Agent tool");
        requireCallback(tool.execute, "Agent tool execute()");
        assertToolApproval(tool.approval, manifest.requires.contributions?.agentTools);
        const { library } = domain;
        return trackAction((source) =>
          registerToolContribution(
            {
              ...tool,
              ...branded(tool.name),
              resolveBookCards: library
                ? (ids, signal) =>
                    lifecycle.read(
                      "agentTools.bookCards",
                      (active) => resolvePluginBookCards(ids, self().domains.library!.queries.books.list, active),
                      signal,
                    )
                : undefined,
              ...agentBookGrant,
            },
            source,
          ),
        );
      },
    })),
    agentContextProviders: granted("agentContextProviders", () => ({
      register: (provider) => {
        requireId(provider?.id, "Agent context provider");
        requireCallback(provider.provide, "Agent context provider provide()");
        return trackContribution((source) =>
          registerAgentContextProviderContribution(
            {
              ...provider,
              ...branded(provider.id),
              provide: (input) =>
                inItsScope(
                  input.scope.kind === "book" ? input.scope.bookId : null,
                  "agent context provider",
                  async () => provider.provide(input),
                ),
              ...agentBookGrant,
            },
            source,
          ),
        );
      },
    })),
    agentRetrievalProviders: granted("agentRetrievalProviders", () => ({
      register: (provider) => {
        requireId(provider?.id, "Agent retrieval provider");
        requireCallback(provider.retrieve, "Agent retrieval provider retrieve()");
        return trackContribution((source) =>
          registerAgentRetrievalProviderContribution(
            {
              ...provider,
              ...branded(provider.id),
              retrieve: (input) =>
                inItsScope(
                  input.scope.kind === "book" ? input.scope.bookId : null,
                  "agent retrieval provider",
                  async () => provider.retrieve(input),
                ),
              ...agentBookGrant,
            },
            source,
          ),
        );
      },
    })),
    memoryCandidateProviders: granted("memoryCandidateProviders", () => ({
      register: (provider) => {
        requireId(provider?.id, "Memory candidate provider");
        requireCallback(provider.propose, "Memory candidate provider propose()");
        return trackContribution((source) =>
          registerMemoryCandidateProviderContribution(
            {
              ...provider,
              ...branded(provider.id),
              ...(objectAccess.restricted
                ? {
                    propose: async (input) => {
                      if (input.scope.kind !== "book")
                        throw pluginObjectAccessDenied("memory candidate provider global scope");
                      return runFenced(
                        objectAccess.beginBook(input.scope.bookId, "memory candidate provider"),
                        async () => provider.propose(input),
                        {
                          verify: (proposals) => {
                            if (!Array.isArray(proposals) || proposals.some((candidate) => candidate.scope !== "book"))
                              throw pluginObjectAccessDenied("memory candidate provider result");
                          },
                        },
                      );
                    },
                  }
                : {}),
              ...agentBookGrant,
            },
            source,
          ),
        );
      },
    })),
    syncTransports: granted("syncTransports", () => ({
      register: (transport) => {
        const id = requireStrictId(transport?.id, "Sync transport");
        const open = requireCallback(transport.open, "Sync transport open()");
        return trackContribution((source) => {
          const unregister = registerSyncTransport(
            manifest.id,
            {
              id,
              label: transport.label,
              open,
            },
            releasePluginCallbacks,
            source,
          );
          let disposed = false;
          const dispose = (retirement: DomainActor = source) => {
            if (disposed) return;
            disposed = true;
            lifecycle.signal.removeEventListener("abort", cancel);
            lifecycle.trackCleanup(unregister(retirement));
          };
          const cancel = () => dispose(source);
          // Retire session waiters before native cancellation races back
          // through provider callbacks during the quiescence barrier.
          lifecycle.signal.addEventListener("abort", cancel, { once: true });
          if (lifecycle.signal.aborted) dispose();
          return { dispose };
        });
      },
    })),
  };
}
