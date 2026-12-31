/**
 * Host-rendered Z-Library surfaces: the account page, the sign-in form, the
 * search form and results, a book’s details, and the live download progress.
 */
import type {
  PluginAction,
  PluginBlock,
  PluginContext,
  PluginFormField,
  PluginFormView,
  PluginFormValues,
  PluginView,
  PluginViewResult,
} from "@read-aware/plugin-types";
import { DEFAULT_SITE, SITE_OPTIONS, errorCode, type AccountState, type ZlibClient, type ZlibSite } from "./client";
import type { DownloadController, DownloadState } from "./download";
import { reason, tr } from "./strings";
import {
  SEARCH_EXTENSIONS,
  SEARCH_LANGUAGES,
  SEARCH_ORDERS,
  type SearchFilters,
  type SearchOrder,
  type ZlibBook,
} from "./zlibrary";

const ORDER_LABELS: Record<SearchOrder, Parameters<typeof tr>[1]> = {
  popular: "orderPopular",
  bestmatch: "orderBestmatch",
  date: "orderDate",
  titleA: "orderTitleA",
  title: "orderTitle",
  year: "orderYear",
  filesize: "orderFilesize",
  filesizeA: "orderFilesizeA",
};

function siteOf(value: unknown): ZlibSite {
  return typeof value === "string" && (SITE_OPTIONS as readonly string[]).includes(value)
    ? (value as ZlibSite)
    : DEFAULT_SITE;
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** The login form, with the same encrypted secret store the manifest would use. */
export function loginFormView(ctx: PluginContext, client: ZlibClient, controller: DownloadController): PluginFormView {
  const locale = ctx.locale;
  const config = client.readConfig();
  const fields: PluginFormField[] = [
    {
      kind: "text",
      id: "email",
      label: tr(locale, "emailLabel"),
      value: config.email,
      placeholder: tr(locale, "emailPlaceholder"),
      helperText: tr(locale, "emailHelper"),
      inputMode: "email",
      maxLength: 254,
    },
    {
      kind: "text",
      id: "password",
      inputMode: "password",
      agentHidden: true,
      label: tr(locale, "passwordLabel"),
      placeholder: tr(locale, "passwordPlaceholder"),
      helperText: tr(locale, "passwordHelper"),
    },
    {
      kind: "select",
      id: "site",
      label: tr(locale, "siteLabel"),
      value: config.site,
      options: SITE_OPTIONS.map((site) => ({ value: site, label: site })),
      helperText: tr(locale, "siteHelper"),
    },
  ];
  return {
    kind: "form",
    title: tr(locale, "signInTitle"),
    fields,
    submitLabel: tr(locale, "signInSubmit"),
    onSubmit: async (values: PluginFormValues): Promise<PluginViewResult> => {
      const email = typeof values.email === "string" ? values.email.trim() : "";
      const site = siteOf(values.site);
      const fieldErrors: Record<string, string> = {};
      if (!email) fieldErrors.email = tr(locale, "loginEmailRequired");
      else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fieldErrors.email = tr(locale, "loginEmailInvalid");
      const password = typeof values.password === "string" ? values.password : "";
      if (!password) fieldErrors.password = tr(locale, "loginPasswordRequired");
      if (Object.keys(fieldErrors).length) return { fieldErrors };
      await client.writeConfig({ email, site });
      try {
        const state = await client.login(email, password);
        return {
          view: settingsView(ctx, client, controller, state),
          navigation: "reset",
          toast: tr(locale, "signedInToast"),
        };
      } catch (error) {
        return { fieldErrors: { password: reason(locale, errorCode(error)) } };
      }
    },
  };
}

function settingsActions(
  ctx: PluginContext,
  client: ZlibClient,
  controller: DownloadController,
  state: AccountState,
): PluginAction[] {
  const locale = ctx.locale;
  const actions: PluginAction[] = [];
  if (state.loggedIn) {
    actions.push({
      id: "search",
      label: tr(locale, "searchAction"),
      icon: "magnifying-glass",
      variant: "solid",
      priority: "primary",
      run: () => ({ view: searchFormView(ctx, client, controller), navigation: "push" }),
    });
    actions.push({
      id: "switch-account",
      label: tr(locale, "switchAccount"),
      icon: "arrow-right",
      priority: "secondary",
      run: () => ({ view: loginFormView(ctx, client, controller), navigation: "push" }),
    });
  } else {
    actions.push({
      id: "sign-in",
      label: tr(locale, "signInAction"),
      icon: "arrow-right",
      variant: "solid",
      priority: "primary",
      run: () => ({ view: loginFormView(ctx, client, controller), navigation: "push" }),
    });
  }
  if (state.loggedIn || state.email) {
    actions.push({
      id: "refresh",
      label: tr(locale, "refreshAccount"),
      icon: "arrows-clockwise",
      priority: "secondary",
      run: async () => {
        const refreshed = await client.describeAccount({ refresh: true });
        return { view: settingsView(ctx, client, controller, refreshed), navigation: "reset" };
      },
    });
  }
  if (state.loggedIn) {
    actions.push({
      id: "sign-out",
      label: tr(locale, "signOutAction"),
      icon: "trash",
      variant: "danger",
      priority: "secondary",
      run: async () => {
        const next = await client.logout();
        return {
          view: settingsView(ctx, client, controller, next),
          navigation: "reset",
          toast: tr(locale, "signedOutToast"),
        };
      },
    });
  }
  return actions;
}

export function settingsView(
  ctx: PluginContext,
  client: ZlibClient,
  controller: DownloadController,
  state: AccountState,
): PluginView {
  const locale = ctx.locale;
  const rows: { label: string; value: string }[] = [
    { label: tr(locale, "accountStatus"), value: state.loggedIn ? tr(locale, "signedIn") : tr(locale, "notSignedIn") },
  ];
  if (state.loggedIn) {
    const account = state.name && state.email ? `${state.name} (${state.email})` : state.name || state.email;
    if (account) rows.push({ label: tr(locale, "accountName"), value: account });
    if (state.dailyLimit) rows.push({ label: tr(locale, "dailyLimit"), value: state.dailyLimit });
  }
  rows.push({ label: tr(locale, "site"), value: state.site });
  const blocks: PluginBlock[] = [
    {
      kind: "section",
      title: tr(locale, "accountSection"),
      blocks: [
        { kind: "keyValue", layout: "inline", rows },
        ...(state.error
          ? [{ kind: "alert", variant: "destructive", message: reason(locale, state.error) } as PluginBlock]
          : []),
        { kind: "text", variant: "caption", tone: "muted", text: tr(locale, "accountNote") },
      ],
    },
    { kind: "actions", actions: settingsActions(ctx, client, controller, state), align: "start" },
  ];
  return { kind: "blocks", blocks };
}

export async function settingsRoot(
  ctx: PluginContext,
  client: ZlibClient,
  controller: DownloadController,
): Promise<PluginView> {
  return settingsView(ctx, client, controller, await client.describeAccount());
}

export function searchFormView(
  ctx: PluginContext,
  client: ZlibClient,
  controller: DownloadController,
  initialQuery = "",
): PluginFormView {
  const locale = ctx.locale;
  const fields: PluginFormField[] = [
    {
      kind: "text",
      id: "q",
      label: tr(locale, "searchQuery"),
      value: initialQuery,
      placeholder: tr(locale, "searchQueryPlaceholder"),
      maxLength: 200,
    },
    {
      kind: "select",
      id: "language",
      label: tr(locale, "bookLanguage"),
      value: "",
      options: [
        { value: "", label: tr(locale, "anyLanguage") },
        ...SEARCH_LANGUAGES.map((language) => ({ value: language, label: capitalize(language) })),
      ],
    },
    {
      kind: "select",
      id: "extension",
      label: tr(locale, "bookFormat"),
      value: "",
      options: [
        { value: "", label: tr(locale, "anyExtension") },
        ...SEARCH_EXTENSIONS.map((extension) => ({ value: extension, label: extension })),
      ],
    },
    {
      kind: "text",
      id: "yearFrom",
      label: tr(locale, "yearFrom"),
      placeholder: tr(locale, "yearPlaceholder"),
      maxLength: 4,
    },
    {
      kind: "text",
      id: "yearTo",
      label: tr(locale, "yearTo"),
      placeholder: tr(locale, "yearPlaceholder"),
      maxLength: 4,
    },
    {
      kind: "select",
      id: "order",
      label: tr(locale, "orderLabel"),
      value: "bestmatch",
      options: SEARCH_ORDERS.map((order) => ({ value: order, label: tr(locale, ORDER_LABELS[order]) })),
    },
  ];
  return {
    kind: "form",
    title: tr(locale, "searchTitle"),
    fields,
    submitLabel: tr(locale, "searchSubmit"),
    onSubmit: async (values: PluginFormValues): Promise<PluginViewResult> => {
      const query = typeof values.q === "string" ? values.q.trim() : "";
      const fieldErrors: Record<string, string> = {};
      if (!query) fieldErrors.q = tr(locale, "searchQueryRequired");
      const yearFrom = typeof values.yearFrom === "string" ? values.yearFrom.trim() : "";
      const yearTo = typeof values.yearTo === "string" ? values.yearTo.trim() : "";
      if (yearFrom && !/^\d{4}$/.test(yearFrom)) fieldErrors.yearFrom = tr(locale, "yearInvalid");
      if (yearTo && !/^\d{4}$/.test(yearTo)) fieldErrors.yearTo = tr(locale, "yearInvalid");
      if (!fieldErrors.yearFrom && !fieldErrors.yearTo && yearFrom && yearTo && Number(yearFrom) > Number(yearTo))
        fieldErrors.yearTo = tr(locale, "yearInvalid");
      if (Object.keys(fieldErrors).length) return { fieldErrors };
      const order = SEARCH_ORDERS.includes(values.order as SearchOrder) ? (values.order as SearchOrder) : "bestmatch";
      const filters: SearchFilters = {
        query,
        ...(typeof values.language === "string" && values.language ? { language: values.language } : {}),
        ...(typeof values.extension === "string" && values.extension ? { extension: values.extension } : {}),
        ...(yearFrom ? { yearFrom } : {}),
        ...(yearTo ? { yearTo } : {}),
        order,
      };
      return { view: await searchView(ctx, client, controller, filters, 1), navigation: "push" };
    },
  };
}

function errorView(
  ctx: PluginContext,
  client: ZlibClient,
  controller: DownloadController,
  code: string,
  title: string,
  retry?: () => Promise<PluginViewResult>,
): PluginView {
  const locale = ctx.locale;
  const needsSignIn =
    code === "not-configured" ||
    code === "invalid-credentials" ||
    code === "session-expired" ||
    code === "login-failed";
  const actions: PluginAction[] = [];
  if (needsSignIn) {
    actions.push({
      id: "sign-in",
      label: tr(locale, "signInAction"),
      icon: "arrow-right",
      variant: "solid",
      priority: "primary",
      run: () => ({ view: loginFormView(ctx, client, controller), navigation: "replace" }),
    });
  }
  if (retry) {
    actions.push({
      id: "retry",
      label: tr(locale, "tryAgain"),
      icon: "arrows-clockwise",
      ...(actions.length === 0 ? { variant: "solid" as const, priority: "primary" as const } : {}),
      run: retry,
    });
  }
  return {
    kind: "blocks",
    title,
    blocks: [
      { kind: "alert", variant: "destructive", message: reason(locale, code) },
      ...(actions.length ? [{ kind: "actions", actions, align: "start" } as PluginBlock] : []),
    ],
  };
}

function retrySearch(
  ctx: PluginContext,
  client: ZlibClient,
  controller: DownloadController,
  filters: SearchFilters,
  page: number,
) {
  return async (): Promise<PluginViewResult> => ({
    view: await searchView(ctx, client, controller, filters, page),
    navigation: "replace",
  });
}

async function searchView(
  ctx: PluginContext,
  client: ZlibClient,
  controller: DownloadController,
  filters: SearchFilters,
  page: number,
): Promise<PluginView> {
  const locale = ctx.locale;
  const title = tr(locale, "resultsTitle", { query: filters.query });
  try {
    const result = await client.search(filters, page);
    return resultsView(ctx, client, controller, filters, result, page, title);
  } catch (error) {
    return errorView(
      ctx,
      client,
      controller,
      errorCode(error),
      title,
      retrySearch(ctx, client, controller, filters, page),
    );
  }
}

function resultsView(
  ctx: PluginContext,
  client: ZlibClient,
  controller: DownloadController,
  filters: SearchFilters,
  result: { books: ZlibBook[]; hasNext: boolean },
  page: number,
  title: string,
): PluginView {
  const locale = ctx.locale;
  const items = result.books.map((book, index) => ({
    id: `${page}:${book.id || book.download}:${index}`,
    title: book.title || book.id || tr(locale, "downloadAction"),
    subtitle: [book.author, book.publisher, book.year].filter(Boolean).join(" · ") || undefined,
    keywords: [book.author, book.publisher, book.language, book.isbn, book.year].filter(Boolean),
    accessories: [
      ...(book.extension ? [{ kind: "text" as const, text: book.extension.toUpperCase() }] : []),
      ...(book.filesize ? [{ kind: "text" as const, text: book.filesize }] : []),
      ...(book.language ? [{ kind: "text" as const, text: book.language }] : []),
    ],
    onSelect: () => ({ view: bookDetailView(ctx, client, controller, book), navigation: "push" as const }),
  }));
  const pagination =
    page > 1 || result.hasNext
      ? {
          page,
          ...(page > 1
            ? {
                onPrevious: async (): Promise<PluginViewResult> => ({
                  view: await searchView(ctx, client, controller, filters, page - 1),
                  navigation: "replace",
                }),
              }
            : {}),
          ...(result.hasNext
            ? {
                onNext: async (): Promise<PluginViewResult> => ({
                  view: await searchView(ctx, client, controller, filters, page + 1),
                  navigation: "replace",
                }),
              }
            : {}),
        }
      : undefined;
  return {
    kind: "list",
    title,
    items,
    emptyText: tr(locale, "noResults"),
    ...(pagination ? { pagination } : {}),
    actions: [
      {
        id: "new-search",
        label: tr(locale, "searchAnother"),
        icon: "magnifying-glass",
        run: () => ({ view: searchFormView(ctx, client, controller, filters.query), navigation: "replace" }),
      },
    ],
  };
}

function bookDetailView(
  ctx: PluginContext,
  client: ZlibClient,
  controller: DownloadController,
  book: ZlibBook,
): PluginView {
  const locale = ctx.locale;
  const rows: { label: string; value: string }[] = [];
  if (book.author) rows.push({ label: tr(locale, "bookAuthor"), value: book.author });
  if (book.publisher) rows.push({ label: tr(locale, "bookPublisher"), value: book.publisher });
  if (book.year) rows.push({ label: tr(locale, "bookYear"), value: book.year });
  if (book.language) rows.push({ label: tr(locale, "bookLanguage"), value: book.language });
  if (book.extension) rows.push({ label: tr(locale, "bookFormat"), value: book.extension.toUpperCase() });
  if (book.filesize) rows.push({ label: tr(locale, "bookSize"), value: book.filesize });
  if (book.rating) rows.push({ label: tr(locale, "bookRating"), value: book.rating });
  if (book.isbn) rows.push({ label: tr(locale, "bookIsbn"), value: book.isbn });
  const blocks: PluginBlock[] = [];
  if (client.downloadedBookId(book))
    blocks.push({ kind: "text", variant: "caption", tone: "muted", text: tr(locale, "inLibrary") });
  if (rows.length) blocks.push({ kind: "keyValue", layout: "stacked", rows });
  return {
    kind: "detail",
    title: book.title || book.id,
    content: blocks,
    actions: [
      {
        id: "download",
        label: tr(locale, "downloadAction"),
        icon: "download-simple",
        variant: "solid",
        priority: "primary",
        run: () => {
          if (!controller.running()) controller.start(book);
          return { view: downloadView(ctx, client, controller), navigation: "push" };
        },
      },
    ],
  };
}

function progressBlocks(
  ctx: PluginContext,
  client: ZlibClient,
  controller: DownloadController,
  state: DownloadState,
): PluginBlock[] {
  const locale = ctx.locale;
  switch (state.phase) {
    case "downloading":
      return [
        { kind: "heading", text: tr(locale, "downloadingTitle"), caption: state.book.title },
        {
          kind: "progress",
          value: state.total ? state.received : null,
          ...(state.total ? { max: state.total, showValue: true } : {}),
          label: state.book.title,
          cancel: {
            id: "cancel-download",
            label: tr(locale, "cancelAction"),
            run: () => {
              controller.cancel();
              return null;
            },
          },
        },
      ];
    case "importing":
      return [
        { kind: "heading", text: tr(locale, "importingTitle"), caption: state.book.title },
        { kind: "progress", value: null, label: state.book.title },
      ];
    case "done": {
      const actions: PluginAction[] = [
        {
          id: "search-again",
          label: tr(locale, "searchAnother"),
          icon: "magnifying-glass",
          run: () => ({ view: searchFormView(ctx, client, controller), navigation: "replace" }),
        },
        {
          id: "done",
          label: tr(locale, "doneAction"),
          icon: "check",
          variant: "solid",
          priority: "primary",
          run: () => ({ close: true }),
        },
      ];
      return [
        {
          kind: "heading",
          text: tr(locale, state.outcome.status === "duplicate" ? "alreadyAddedTitle" : "addedTitle"),
          caption: state.book.title,
        },
        ...(state.book.extension
          ? [
              {
                kind: "keyValue" as const,
                layout: "inline" as const,
                rows: [{ label: tr(locale, "bookFormat"), value: state.book.extension.toUpperCase() }],
              },
            ]
          : []),
        { kind: "actions", actions, align: "start" },
      ];
    }
    case "cancelled": {
      const actions: PluginAction[] = [
        {
          id: "retry",
          label: tr(locale, "tryAgain"),
          icon: "arrows-clockwise",
          variant: "solid",
          priority: "primary",
          run: () => {
            controller.start(state.book);
            return { view: downloadView(ctx, client, controller), navigation: "replace" };
          },
        },
        {
          id: "done",
          label: tr(locale, "doneAction"),
          run: () => ({ close: true }),
        },
      ];
      return [
        { kind: "alert", message: tr(locale, "downloadCancelled") },
        { kind: "actions", actions, align: "start" },
      ];
    }
    case "failed": {
      const actions: PluginAction[] = [
        {
          id: "retry",
          label: tr(locale, "tryAgain"),
          icon: "arrows-clockwise",
          variant: "solid",
          priority: "primary",
          run: () => {
            controller.start(state.book);
            return { view: downloadView(ctx, client, controller), navigation: "replace" };
          },
        },
        {
          id: "done",
          label: tr(locale, "doneAction"),
          run: () => ({ close: true }),
        },
      ];
      return [
        { kind: "heading", text: state.book.title },
        { kind: "alert", variant: "destructive", message: reason(locale, state.code) },
        { kind: "actions", actions, align: "start" },
      ];
    }
  }
}

export function downloadView(ctx: PluginContext, client: ZlibClient, controller: DownloadController): PluginView {
  const render = (): PluginView => {
    const state = controller.state();
    if (!state)
      return {
        kind: "blocks",
        blocks: [{ kind: "text", variant: "caption", tone: "muted", text: tr(ctx.locale, "downloadingTitle") }],
      };
    return { kind: "blocks", blocks: progressBlocks(ctx, client, controller, state) };
  };
  return {
    ...render(),
    live: {
      subscribe(channel) {
        let revision = 0;
        let active = true;
        const publish = async () => {
          if (!active) return;
          try {
            await ctx.services.ui.publishView(channel, { revision: ++revision, view: render() });
          } catch (error) {
            console.warn("Z-Library: updating the download view failed", error);
          }
        };
        const unsubscribe = controller.subscribe(() => void publish());
        void publish();
        return {
          dispose() {
            active = false;
            unsubscribe();
          },
        };
      },
    },
  };
}

/** Context action entry: search immediately for the book the reader asked about. */
export async function searchForQuery(
  ctx: PluginContext,
  client: ZlibClient,
  controller: DownloadController,
  query: string,
): Promise<PluginViewResult> {
  const filters: SearchFilters = { query: query.trim(), order: "bestmatch" };
  return { view: await searchView(ctx, client, controller, filters, 1) };
}
