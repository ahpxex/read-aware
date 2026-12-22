/**
 * The bounds of the public contracts (plugins, the agent, the UI): each
 * normalizer takes the value at its limit and refuses the next one, refuses a
 * field it does not know, and refuses anything that is not a plain request.
 * Native storage re-checks some of these limits, so a limit that drifts by one
 * here is a request one side accepts and the other refuses.
 */
import { describe, expect, test } from "bun:test";
import { validateAnnotationMutations } from "./annotation-mutations";
import { normalizeAnnotationObservation } from "./annotation-observation";
import { normalizeAnnotationPageQuery } from "./annotation-query";
import {
  normalizeBookClassification,
  validateClassificationBookId,
  validateSpoilerProtection,
} from "./book-classification";
import { MAX_BOOK_EXPORT_BATCH, normalizeBookExportIds } from "./book-export";
import { normalizeBookGraphTaskOptions } from "./book-graph-task";
import { normalizeBookImageQuery, normalizeBookImagesQuery } from "./book-images";
import { normalizeBookNavigationTargetsQuery } from "./book-navigation-targets";
import { normalizeBookRangeQuery } from "./book-range";
import { normalizeBookReferenceQuery, normalizeBookReferencesQuery } from "./book-references";
import { MAX_BOOK_REMOVAL_BATCH, normalizeBookRemovalCleanupQuery, normalizeBookRemovalIds } from "./book-removal";
import { normalizeBookTextPrepareOptions } from "./book-text";
import { CHANGE_AREAS, normalizeChangesQuery } from "./changes";
import { normalizeConversationTarget, normalizeConversationTurnRequest } from "./conversation-control";
import { normalizeEntityDecision, normalizeEntityQuery } from "./entity-registry";
import { normalizeHostCommandRequest } from "./host-commands";
import {
  normalizeClipboardText,
  normalizeExternalUrl,
  normalizeHostExportDescription,
  normalizePluginContributionQuery,
  normalizePluginDirectoryQuery,
} from "./host-io";
import { normalizeHostSyncFlow } from "./host-sync";
import { normalizeHostWindowRequest } from "./host-window";
import { validateInteractionForm, validateInteractionFormValues, type InteractionForm } from "./interaction-form";
import { AppError } from "./errors";
import { normalizeDurableJobPlan } from "./jobs";
import { normalizeMemoryMutation, validateMemoryId } from "./memory-management";
import { normalizeMemoryPageQuery } from "./memory-page";
import { normalizeMemoryQuery } from "./memory-query";
import { normalizeOnboardingChange, prepareOnboardingAnswers } from "./onboarding";
import { PLUGIN_ASSET_MAX_BYTES, PLUGIN_ASSET_MAX_COUNT, PLUGIN_ASSET_TOTAL_BYTES } from "./plugin-assets";
import { normalizeDeferredRequest, normalizeScheduleControl } from "./plugin-schedules";
import {
  normalizePluginServiceCall,
  normalizePluginServiceQuery,
  normalizePluginServiceSchema,
  normalizePluginServices,
  validatePluginServiceValue,
} from "./plugin-services";
import { normalizeReaderImageRequest } from "./reader-image";
import { assertReaderPanelWidth, MAX_READER_PANEL_WIDTH, MIN_READER_PANEL_WIDTH } from "./reader-panels";
import { assertReaderFocusTarget } from "./reader-focus";
import { normalizeReadingEmphasisRef, normalizeReadingEmphasisWrite } from "./reading-emphasis";
import { normalizeReadingInsightsQuery } from "./reading-insights";
import { normalizeReadingTimeQuery } from "./reading-time";
import { normalizeReminderFields } from "./reminders";
import { resourceDownloadInput } from "./resource-download";
import { validateSettingsOptionsQuery } from "./settings-options";
import { normalizeAtomicOperations } from "./transactions";
import { normalizeUserProfileChange, normalizeUserProfileQuery } from "./user-profile";
import { normalizeWorkspaceQuery, normalizeWorkspaceTarget } from "./workspace";

// Each contract is handed malformed input on purpose, so its parameter type is set aside.
type Contract = (input: never) => unknown;
type Make = (value: unknown) => unknown;

const accepts = (contract: Contract, input: unknown) =>
  expect(() => contract(input as never), `accepts ${JSON.stringify(input)?.slice(0, 120)}`).not.toThrow();
/** Refused as a contract error with its stable code, not by the contract tripping over the input. */
const refuses = (contract: Contract, input: unknown) => {
  const name = `refuses ${JSON.stringify(input)?.slice(0, 120)}`;
  let thrown: unknown;
  try {
    contract(input as never);
  } catch (error) {
    thrown = error;
  }
  expect(thrown, name).toBeInstanceOf(AppError);
};

/** A whole number from `min` to `max`, both included. */
function wholeNumber(contract: Contract, make: Make, min: number, max: number) {
  accepts(contract, make(min));
  accepts(contract, make(max));
  refuses(contract, make(min - 1));
  if (max < Number.MAX_SAFE_INTEGER) refuses(contract, make(max + 1));
  for (const junk of [min + 0.5, Number.NaN, Number.POSITIVE_INFINITY, String(min), null])
    refuses(contract, make(junk));
}

/** Text of 1 to `max` characters that is not only whitespace. */
function boundedText(contract: Contract, make: Make, max: number) {
  accepts(contract, make("x"));
  accepts(contract, make("x".repeat(max)));
  for (const junk of ["", "  ", "x".repeat(max + 1), 7, null]) refuses(contract, make(junk));
}

/** Text of 0 to `max` characters. */
function optionalText(contract: Contract, make: Make, max: number) {
  accepts(contract, make(""));
  accepts(contract, make("x".repeat(max)));
  for (const junk of ["x".repeat(max + 1), 7]) refuses(contract, make(junk));
}

/** A request object with only the fields the contract reads. */
function closedRequest(contract: Contract, valid: Record<string, unknown>) {
  accepts(contract, valid);
  refuses(contract, { ...valid, unknownField: true });
  for (const junk of [null, [], "request", 4]) refuses(contract, junk);
}

const hex = (length: number) => "a".repeat(length);
const list = (length: number, item: (index: number) => unknown) => Array.from({ length }, (_, index) => item(index));

describe("annotations", () => {
  const change = {
    op: "updateNote",
    annotationId: "note",
    expectedRevision: `ann1:${hex(64)}`,
    body: "Body",
  };

  test("a mutation batch", () => {
    const batch = (patch: object) => [{ ...change, ...patch }];
    boundedText(validateAnnotationMutations, (annotationId) => batch({ annotationId }), 512);
    optionalText(validateAnnotationMutations, (body) => batch({ body }), 100_000);
    accepts(
      validateAnnotationMutations,
      list(100, (index) => ({ ...change, annotationId: `note-${index}` })),
    );
    refuses(
      validateAnnotationMutations,
      list(101, (index) => ({ ...change, annotationId: `note-${index}` })),
    );
    for (const expectedRevision of [undefined, 1, `ann1:${hex(63)}`, `ann1:${hex(65)}`, `ann1:${"g".repeat(64)}`])
      refuses(validateAnnotationMutations, batch({ expectedRevision }));
    for (const op of ["updateNote", "remove"]) refuses(validateAnnotationMutations, batch({ op, body: undefined }));
    refuses(validateAnnotationMutations, batch({ op: "recolorHighlight", color: "blue", style: "bold" }));
    refuses(validateAnnotationMutations, batch({ op: "recolorHighlight", color: "red", style: "underline" }));
    accepts(validateAnnotationMutations, batch({ op: "recolorHighlight", color: "blue" }));
    for (const kind of ["highlight", "note", "ask"])
      accepts(validateAnnotationMutations, batch({ op: "remove", kind }));
    refuses(validateAnnotationMutations, batch({ op: "erase", kind: "note" }));
  });

  test("a batch's encoded size is what counts against its 1 MiB", () => {
    const sized = (bytes: number) => {
      const changes = list(11, (index) => ({ ...change, annotationId: `note-${10 + index}`, body: "" })) as {
        body: string;
      }[];
      let left = bytes - new TextEncoder().encode(JSON.stringify(changes)).byteLength;
      for (const item of changes) {
        const take = Math.min(left, 100_000);
        item.body = "x".repeat(take);
        left -= take;
      }
      expect(left).toBe(0);
      return changes;
    };
    accepts(validateAnnotationMutations, sized(1_048_576));
    refuses(validateAnnotationMutations, sized(1_048_577));
  });

  test("a page query", () => {
    wholeNumber(normalizeAnnotationPageQuery, (limit) => ({ limit: limit ?? "none" }), 1, 100);
    boundedText(normalizeAnnotationPageQuery, (bookId) => ({ bookId }), 512);
    optionalText(normalizeAnnotationPageQuery, (query) => ({ query }), 500);
    accepts(normalizeAnnotationPageQuery, { cursor: "x".repeat(8192) });
    refuses(normalizeAnnotationPageQuery, { cursor: "x".repeat(8193) });
    for (const junk of [null, [], "x"]) refuses(normalizeAnnotationPageQuery, junk);
  });

  test("an observation names either one annotation or a page", () => {
    closedRequest(normalizeAnnotationObservation, { kind: "inspect", annotationId: "a" });
    closedRequest(normalizeAnnotationObservation, { kind: "page" });
    boundedText(normalizeAnnotationObservation, (annotationId) => ({ kind: "inspect", annotationId }), 512);
    refuses(normalizeAnnotationObservation, { kind: "watch" });
    refuses(normalizeAnnotationObservation, { kind: "page", annotationId: "a" });
    refuses(normalizeAnnotationObservation, { kind: "page", query: { limit: 101 } });
    refuses(normalizeAnnotationObservation, { kind: "page", query: { color: "blue" } });
    expect(normalizeAnnotationObservation({ kind: "inspect", annotationId: "a" })).toEqual({
      kind: "inspect",
      annotationId: "a",
    });
    expect(normalizeAnnotationObservation({ kind: "page" })).toEqual({ kind: "page", query: { limit: 20 } });
    const query = { bookId: "b", kind: "note", query: "habit", cursor: "c", limit: 5 } as const;
    expect(normalizeAnnotationObservation({ kind: "page", query })).toEqual({ kind: "page", query });
  });
});

describe("books", () => {
  test("a classification", () => {
    const change = { bookId: "b", narrativity: "narrative", expectedRevision: `bcl1:${hex(64)}` };
    closedRequest(normalizeBookClassification, change);
    boundedText(normalizeBookClassification, (bookId) => ({ ...change, bookId }), 256);
    boundedText(validateClassificationBookId, (id) => id, 256);
    accepts(normalizeBookClassification, { ...change, narrativity: "expository" });
    for (const patch of [
      { narrativity: "poetic" },
      { expectedRevision: `bcl1:${hex(63)}` },
      { spoilerSensitive: "no" },
    ])
      refuses(normalizeBookClassification, { ...change, ...patch });
    expect(normalizeBookClassification({ ...change, spoilerSensitive: false } as never)).toHaveProperty(
      "spoilerSensitive",
      false,
    );
  });

  test("spoiler protection is on or off for one named book", () => {
    expect(() => validateSpoilerProtection("b", true)).not.toThrow();
    expect(() => validateSpoilerProtection("b", false)).not.toThrow();
    expect(() => validateSpoilerProtection("b", "on" as never)).toThrow();
    expect(() => validateSpoilerProtection(" ", true)).toThrow();
  });

  test("an export or a removal names 1 to 1000 books, each once", () => {
    for (const [contract, max] of [
      [normalizeBookExportIds, MAX_BOOK_EXPORT_BATCH],
      [normalizeBookRemovalIds, MAX_BOOK_REMOVAL_BATCH],
    ] as const) {
      expect(max).toBe(1_000);
      boundedText(contract, (id) => [id], 256);
      accepts(
        contract,
        list(max, (index) => `book-${index}`),
      );
      refuses(
        contract,
        list(max + 1, (index) => `book-${index}`),
      );
      for (const junk of [[], "book", null]) refuses(contract, junk);
      expect(contract(["a", "b", "a"])).toEqual(["a", "b"]);
    }
  });

  test("a removal cleanup page", () => {
    wholeNumber(normalizeBookRemovalCleanupQuery, (limit) => ({ limit: limit ?? "none" }), 1, 100);
    boundedText(normalizeBookRemovalCleanupQuery, (after) => ({ after: after ?? 0 }), 256);
    for (const junk of [null, []]) refuses(normalizeBookRemovalCleanupQuery, junk);
    expect(normalizeBookRemovalCleanupQuery()).toEqual({ limit: 50, after: null });
    expect(normalizeBookRemovalCleanupQuery({ after: "b", limit: 2 })).toEqual({ limit: 2, after: "b" });
  });

  test("a graph run", () => {
    wholeNumber(normalizeBookGraphTaskOptions, (maxChapters) => ({ maxChapters }), 1, 1000);
    closedRequest(normalizeBookGraphTaskOptions, { maxChapters: 3 });
    expect(normalizeBookGraphTaskOptions(undefined)).toEqual({ maxChapters: 20 });
    expect(normalizeBookGraphTaskOptions(undefined, 7)).toEqual({ maxChapters: 7 });
    expect(normalizeBookGraphTaskOptions({ maxChapters: 3 })).toEqual({ maxChapters: 3 });
  });

  test("references, images and navigation targets share one page contract", () => {
    const source = { bookId: "b", contentVersion: "v", sectionIndex: 0 };
    for (const contract of [normalizeBookReferencesQuery, normalizeBookImagesQuery]) {
      closedRequest(contract, source);
      boundedText(contract, (bookId) => ({ ...source, bookId }), 512);
      boundedText(contract, (contentVersion) => ({ ...source, contentVersion }), 256);
      wholeNumber(contract, (sectionIndex) => ({ ...source, sectionIndex }), 0, Number.MAX_SAFE_INTEGER);
      wholeNumber(contract, (offset) => ({ ...source, offset }), 0, Number.MAX_SAFE_INTEGER);
      wholeNumber(contract, (limit) => ({ ...source, limit }), 1, 50);
      expect(contract(source)).toEqual({ ...source, offset: 0, limit: 20 });
    }
    const reference = { ...source, index: 2 };
    closedRequest(normalizeBookReferenceQuery, { reference });
    wholeNumber(normalizeBookReferenceQuery, (limit) => ({ reference, limit }), 2, 12000);
    wholeNumber(
      normalizeBookReferenceQuery,
      (index) => ({ reference: { ...reference, index } }),
      0,
      Number.MAX_SAFE_INTEGER,
    );
    refuses(normalizeBookReferenceQuery, { reference: source });
    refuses(normalizeBookReferenceQuery, { reference: { ...reference, alt: "x" } });
    expect(normalizeBookReferenceQuery({ reference })).toEqual({ reference, offset: 0, limit: 4000 });

    closedRequest(normalizeBookImageQuery, { image: reference });
    expect(normalizeBookImageQuery({ image: reference })).toEqual({ image: reference });

    const targets = { bookId: "b", contentVersion: "v", kind: "pages" };
    closedRequest(normalizeBookNavigationTargetsQuery, targets);
    boundedText(normalizeBookNavigationTargetsQuery, (label) => ({ ...targets, label }), 300);
    refuses(normalizeBookNavigationTargetsQuery, { ...targets, kind: "sections", label: "12" });
    refuses(normalizeBookNavigationTargetsQuery, { ...targets, kind: "images" });
    expect(normalizeBookNavigationTargetsQuery({ ...targets, label: "xii" } as never)).toEqual({
      ...targets,
      label: "xii",
      offset: 0,
      limit: 20,
    } as never);
    expect(normalizeBookNavigationTargetsQuery({ ...targets, kind: "sections" } as never)).not.toHaveProperty("label");
  });

  test("a range read", () => {
    const range = { bookId: "b", contentVersion: "v", cfi: "epubcfi(/6/2)" };
    closedRequest(normalizeBookRangeQuery, { range });
    boundedText(normalizeBookRangeQuery, (bookId) => ({ range: { ...range, bookId } }), 512);
    boundedText(normalizeBookRangeQuery, (contentVersion) => ({ range: { ...range, contentVersion } }), 256);
    accepts(normalizeBookRangeQuery, { range: { ...range, cfi: `epubcfi(${"/".repeat(8192 - 9)})` } });
    refuses(normalizeBookRangeQuery, { range: { ...range, cfi: `epubcfi(${"/".repeat(8193 - 9)})` } });
    for (const cfi of ["/6/2", "epubcfi()", "x epubcfi(/6)"])
      refuses(normalizeBookRangeQuery, { range: { ...range, cfi } });
    const quoted = (textQuote: unknown) => ({ range: { ...range, textQuote } });
    boundedText(normalizeBookRangeQuery, (exact) => quoted({ exact }), 12000);
    for (const side of ["prefix", "suffix"])
      optionalText(normalizeBookRangeQuery, (text) => quoted({ exact: "x", [side]: text }), 2000);
    refuses(normalizeBookRangeQuery, quoted({ exact: "x", middle: "y" }));
    wholeNumber(normalizeBookRangeQuery, (offset) => ({ range, offset }), 0, Number.MAX_SAFE_INTEGER);
    wholeNumber(normalizeBookRangeQuery, (limit) => ({ range, limit }), 2, 12000);
    wholeNumber(normalizeBookRangeQuery, (contextChars) => ({ range, contextChars }), 0, 2000);
    expect(normalizeBookRangeQuery({ range })).toEqual({ range, offset: 0, limit: 4000, contextChars: 240 } as never);
  });

  test("a text preparation", () => {
    closedRequest(normalizeBookTextPrepareOptions, {});
    wholeNumber(normalizeBookTextPrepareOptions, (timeoutMs) => ({ timeoutMs }), 1000, 7_200_000);
    refuses(normalizeBookTextPrepareOptions, { rebuild: "yes" });
    refuses(normalizeBookTextPrepareOptions, { priority: "urgent" });
    expect(normalizeBookTextPrepareOptions()).toEqual({ rebuild: false, priority: "normal", timeoutMs: 1_800_000 });
    const chosen = { rebuild: true, priority: "background", timeoutMs: 5000 } as const;
    expect(normalizeBookTextPrepareOptions(chosen)).toEqual(chosen);
  });
});

describe("the reader", () => {
  test("a docked panel is 240 to 640 pixels wide, and only two panels resize", () => {
    expect([MIN_READER_PANEL_WIDTH, MAX_READER_PANEL_WIDTH]).toEqual([240, 640]);
    for (const panel of ["toc", "chat"] as const)
      wholeNumber(
        (width: never) => assertReaderPanelWidth(panel, width),
        (width) => width,
        240,
        640,
      );
    expect(() => assertReaderPanelWidth("annotations" as never, 300)).toThrow();
  });

  test("focus goes to the content, the contents list or the chat", () => {
    for (const target of ["content", "toc", "chat"]) expect(() => assertReaderFocusTarget(target)).not.toThrow();
    for (const target of ["annotations", "", null]) expect(() => assertReaderFocusTarget(target)).toThrow();
  });

  test("an image request pans by at most one view in each direction", () => {
    const pan = { id: "image", action: "pan", dx: 0, dy: 0 };
    closedRequest(normalizeReaderImageRequest, pan);
    for (const axis of ["dx", "dy"]) {
      for (const value of [-1, 0.5, 1]) accepts(normalizeReaderImageRequest, { ...pan, [axis]: value });
      for (const value of [-1.01, 1.01, Number.NaN, "1"])
        refuses(normalizeReaderImageRequest, { ...pan, [axis]: value });
    }
    for (const action of ["zoom-in", "zoom-out", "rotate", "reset", "close"]) {
      expect(normalizeReaderImageRequest({ id: "image", action } as never)).toEqual({ id: "image", action } as never);
      refuses(normalizeReaderImageRequest, { id: "image", action, dx: 1 });
    }
    refuses(normalizeReaderImageRequest, { id: "image", action: "flip" });
    accepts(normalizeReaderImageRequest, { ...pan, id: "x".repeat(256) });
    for (const id of ["", "x".repeat(257), 1]) refuses(normalizeReaderImageRequest, { ...pan, id });
  });

  test("temporary emphasis covers 1 to 64 ranges of one version of one book", () => {
    const range = { bookId: "b", contentVersion: "v", cfi: "epubcfi(/6/2)" };
    closedRequest(normalizeReadingEmphasisWrite, { ranges: [range] });
    accepts(normalizeReadingEmphasisWrite, { ranges: list(64, () => range) });
    refuses(normalizeReadingEmphasisWrite, { ranges: list(65, () => range) });
    refuses(normalizeReadingEmphasisWrite, { ranges: [] });
    refuses(normalizeReadingEmphasisWrite, { ranges: [range, { ...range, bookId: "other" }] });
    refuses(normalizeReadingEmphasisWrite, { ranges: [range, { ...range, contentVersion: "other" }] });
    refuses(normalizeReadingEmphasisWrite, { ranges: [range], style: "bold" });
    // Replacing one names both its identity and the revision seen.
    refuses(normalizeReadingEmphasisWrite, { ranges: [range], id: "e" });
    refuses(normalizeReadingEmphasisWrite, { ranges: [range], expectedRevision: 1 });
    expect(normalizeReadingEmphasisWrite({ ranges: [range] })).toEqual({
      ranges: [range],
      style: "highlight",
    } as never);
    expect(
      normalizeReadingEmphasisWrite({ ranges: [range], style: "underline", id: "e", expectedRevision: 2 }),
    ).toEqual({ ranges: [range], style: "underline", id: "e", expectedRevision: 2 } as never);
    const ref = { id: "e", expectedRevision: 1 };
    closedRequest(normalizeReadingEmphasisRef, ref);
    boundedText(normalizeReadingEmphasisRef, (id) => ({ ...ref, id }), 256);
    wholeNumber(
      normalizeReadingEmphasisRef,
      (expectedRevision) => ({ ...ref, expectedRevision }),
      1,
      Number.MAX_SAFE_INTEGER,
    );
  });
});

describe("the reader's history", () => {
  test("a changes cursor", () => {
    closedRequest(normalizeChangesQuery, { areas: ["library"] });
    const query = (patch: object) => ({ areas: ["library"], ...patch });
    boundedText(normalizeChangesQuery, (bookId) => query({ bookId }), 512);
    boundedText(normalizeChangesQuery, (collection) => ({ areas: ["documents"], collection }), 512);
    refuses(normalizeChangesQuery, query({ bookId: "a\u0000b" }));
    refuses(normalizeChangesQuery, query({ collection: "notes" }));
    refuses(normalizeChangesQuery, { areas: [] });
    refuses(normalizeChangesQuery, { areas: ["weather"] });
    refuses(normalizeChangesQuery, { areas: list(CHANGE_AREAS.length + 1, () => "library") });
    const settings = (settingsPaths: unknown) => ({ areas: ["settings"], settingsPaths });
    accepts(normalizeChangesQuery, settings(list(32, (index) => `path.${index}`)));
    refuses(normalizeChangesQuery, settings(list(33, (index) => `path.${index}`)));
    for (const paths of [undefined, [], [""], "path"]) refuses(normalizeChangesQuery, settings(paths));
    refuses(normalizeChangesQuery, query({ settingsPaths: ["path"] }));
    accepts(normalizeChangesQuery, { areas: ["reminders"] });
    refuses(normalizeChangesQuery, { areas: ["reminders"], bookId: "b" });
    expect(
      normalizeChangesQuery({
        areas: ["settings", "library", "settings"],
        settingsPaths: ["b", "a", "b"],
        bookId: "x",
      }),
    ).toEqual({ areas: ["library", "settings"], settingsPaths: ["a", "b"], bookId: "x" });
  });

  test("a reading time query", () => {
    wholeNumber(normalizeReadingTimeQuery, (limit) => ({ limit: limit ?? "none" }), 1, 100);
    boundedText(normalizeReadingTimeQuery, (bookId) => ({ bookId }), 256);
    expect(normalizeReadingTimeQuery()).toEqual({ limit: 50 });
    for (const day of ["2024-02-29", "2026-12-31"]) accepts(normalizeReadingTimeQuery, { localDay: day });
    for (const day of ["2026-02-29", "2026-13-01", "2026-1-01", "", 20261231])
      refuses(normalizeReadingTimeQuery, { localDay: day });
    const after = { bookId: "b", localDay: "2026-12-31", localHour: 5 };
    wholeNumber(normalizeReadingTimeQuery, (localHour) => ({ after: { ...after, localHour } }), 0, 23);
    accepts(normalizeReadingTimeQuery, { bookId: "b", localDay: "2026-12-31", after });
    refuses(normalizeReadingTimeQuery, { bookId: "other", after });
    refuses(normalizeReadingTimeQuery, { localDay: "2026-12-30", after });
    for (const junk of [null, [], { ...after, bookId: "" }, { ...after, localDay: "x" }])
      refuses(normalizeReadingTimeQuery, { after: junk });
    for (const junk of [null, []]) refuses(normalizeReadingTimeQuery, junk);
    expect(normalizeReadingTimeQuery({ bookId: "b", localDay: "2026-12-31", after, limit: 3 })).toEqual({
      bookId: "b",
      localDay: "2026-12-31",
      after,
      limit: 3,
    });
  });

  test("a reading insights query", () => {
    expect(normalizeReadingInsightsQuery()).toEqual({ period: "week" });
    for (const period of ["week", "month", "year", "all"]) accepts(normalizeReadingInsightsQuery, { period });
    refuses(normalizeReadingInsightsQuery, { period: "decade" });
    accepts(normalizeReadingInsightsQuery, { asOfDay: "0100-01-01" });
    refuses(normalizeReadingInsightsQuery, { asOfDay: "0099-12-31" });
    for (const junk of [null, [], { bookId: "" }, { asOfDay: "yesterday" }])
      refuses(normalizeReadingInsightsQuery, junk);
    const asked = { bookId: "b", period: "year", asOfDay: "2026-12-31" } as const;
    expect(normalizeReadingInsightsQuery(asked)).toEqual(asked);
  });

  test("a reminder's words and book", () => {
    const reminder = { title: "Read", schedule: { kind: "weekly", time: "21:00", weekdays: [1] } };
    boundedText(normalizeReminderFields, (title) => ({ ...reminder, title }), 120);
    optionalText(normalizeReminderFields, (note) => ({ ...reminder, note }), 1000);
    accepts(normalizeReminderFields, { ...reminder, bookId: "x".repeat(128) });
    for (const bookId of ["x".repeat(129), " ", 3]) refuses(normalizeReminderFields, { ...reminder, bookId });
    wholeNumber(
      normalizeReminderFields,
      (day) => ({ ...reminder, schedule: { ...reminder.schedule, weekdays: [day] } }),
      1,
      7,
    );
  });
});

describe("conversations and memory", () => {
  test("a turn names a conversation of its own kind", () => {
    const target = { kind: "book", id: "book-1" };
    closedRequest(normalizeConversationTarget, target);
    boundedText(normalizeConversationTarget, (id) => ({ ...target, id }), 256);
    accepts(normalizeConversationTarget, { kind: "global", id: "__global__" });
    accepts(normalizeConversationTarget, { kind: "global", id: "thread-1" });
    refuses(normalizeConversationTarget, { kind: "global", id: "book-1" });
    refuses(normalizeConversationTarget, { kind: "book", id: "thread-1" });
    refuses(normalizeConversationTarget, { kind: "shelf", id: "book-1" });

    const turn = { target, action: "send", text: "Why?" };
    closedRequest(normalizeConversationTurnRequest, turn);
    for (const action of ["send", "draft"])
      boundedText(normalizeConversationTurnRequest, (text) => ({ target, action, text }), 65_536);
    expect(normalizeConversationTurnRequest({ target, action: "retry" } as never)).toEqual({
      target,
      action: "retry",
    } as never);
    refuses(normalizeConversationTurnRequest, { target, action: "retry", text: "Why?" });
    refuses(normalizeConversationTurnRequest, { target, action: "delete", text: "Why?" });
  });

  test("a memory change", () => {
    const forget = { memoryId: "m", expectedRevision: `mem1:${hex(64)}`, op: "forget" };
    closedRequest(normalizeMemoryMutation, forget);
    boundedText(validateMemoryId, (id) => id, 256);
    boundedText(normalizeMemoryMutation, (content) => ({ ...forget, op: "correct", content }), 16_000);
    refuses(normalizeMemoryMutation, { ...forget, expectedRevision: `mem1:${hex(63)}` });
    refuses(normalizeMemoryMutation, { ...forget, op: "setPinned", pinned: "yes" });
    refuses(normalizeMemoryMutation, { ...forget, pinned: true });
    refuses(normalizeMemoryMutation, { ...forget, op: "erase" });
    for (const pinned of [true, false])
      expect(normalizeMemoryMutation({ ...forget, op: "setPinned", pinned } as never)).toEqual({
        ...forget,
        op: "setPinned",
        pinned,
      } as never);
    expect(normalizeMemoryMutation({ ...forget, op: "correct", content: " Likes maps " } as never)).toHaveProperty(
      "content",
      "Likes maps",
    );
  });

  test("a memory query", () => {
    const scopes = ["user"];
    closedRequest(normalizeMemoryQuery, { scopes });
    wholeNumber(normalizeMemoryQuery, (limit) => ({ scopes, limit: limit ?? "none" }), 1, 100);
    optionalText(normalizeMemoryQuery, (query) => ({ scopes, query }), 2000);
    accepts(normalizeMemoryQuery, { scopes: list(16, (index) => `book:${index}`) });
    refuses(normalizeMemoryQuery, { scopes: list(17, (index) => `book:${index}`) });
    accepts(normalizeMemoryQuery, { scopes: [`book:${"x".repeat(256)}`] });
    for (const scope of [`book:${"x".repeat(257)}`, "book:", "book: ", "everyone", 1])
      refuses(normalizeMemoryQuery, { scopes: [scope] });
    refuses(normalizeMemoryQuery, { scopes: [] });
    expect(normalizeMemoryQuery({ scopes: ["user", "global", "user"], query: " maps " })).toEqual({
      scopes: ["user", "global"],
      query: "maps",
      limit: 20,
    });
  });

  test("later pages of memory, entities and the profile name the revision they continue", () => {
    for (const [contract, base, revision] of [
      [normalizeMemoryPageQuery, { scopes: ["user"] }, `mpg1:${hex(64)}`],
      [normalizeMemoryPageQuery, { scopes: ["user"] }, `mpg2:${hex(64)}`],
      [normalizeEntityQuery, { kind: "identities" }, `entities1:${hex(64)}`],
      [normalizeUserProfileQuery, {}, `profile2:${hex(64)}`],
    ] as [Contract, object, string][]) {
      closedRequest(contract, { ...base });
      accepts(contract, { ...base, offset: 0 });
      refuses(contract, { ...base, offset: 1 });
      refuses(contract, { ...base, expectedRevision: revision.slice(0, -1) });
      wholeNumber(contract, (offset) => ({ ...base, offset, expectedRevision: revision }), 0, Number.MAX_SAFE_INTEGER);
    }
  });

  test("an entity query and decision", () => {
    const members = { kind: "members", entityId: "e" };
    wholeNumber(normalizeEntityQuery, (limit) => ({ ...members, limit }), 1, 100);
    boundedText(normalizeEntityQuery, (entityId) => ({ ...members, entityId }), 256);
    optionalText(normalizeEntityQuery, (search) => ({ kind: "identities", search }), 128);
    refuses(normalizeEntityQuery, { ...members, search: "x" });
    refuses(normalizeEntityQuery, { kind: "identities", entityId: "e" });
    refuses(normalizeEntityQuery, { kind: "friends", entityId: "e" });
    expect(normalizeEntityQuery()).toEqual({ kind: "identities", offset: 0, limit: 25 });

    const expectedRevision = `entities1:${hex(64)}`;
    const merge = { op: "merge", keepId: "a", mergedId: "b", expectedRevision };
    closedRequest(normalizeEntityDecision, merge);
    for (const side of ["keepId", "mergedId"])
      boundedText(normalizeEntityDecision, (id) => ({ ...merge, [side]: id }), 256);
    const resolve = { op: "resolve", entityId: "e", kind: "person", canonicalName: "Ada", expectedRevision };
    closedRequest(normalizeEntityDecision, resolve);
    boundedText(normalizeEntityDecision, (entityId) => ({ ...resolve, entityId }), 256);
    boundedText(normalizeEntityDecision, (kind) => ({ ...resolve, kind }), 64);
    boundedText(normalizeEntityDecision, (canonicalName) => ({ ...resolve, canonicalName }), 512);
    boundedText(normalizeEntityDecision, (alias) => ({ ...resolve, aliases: [alias] }), 512);
    accepts(normalizeEntityDecision, { ...resolve, aliases: list(32, (index) => `alias ${index}`) });
    refuses(normalizeEntityDecision, { ...resolve, aliases: list(33, (index) => `alias ${index}`) });
    refuses(normalizeEntityDecision, { ...resolve, op: "rename" });
    refuses(normalizeEntityDecision, { ...merge, expectedRevision: "entities1:1" });
  });

  test("the reader's profile and the onboarding that seeds it", () => {
    const expectedRevision = `profile2:${hex(64)}`;
    closedRequest(normalizeUserProfileChange, { summary: "", expectedRevision });
    optionalText(normalizeUserProfileChange, (summary) => ({ summary, expectedRevision }), 16_000);
    wholeNumber(normalizeUserProfileQuery, (limit) => ({ limit }), 2, 16_000);
    expect(normalizeUserProfileQuery()).toEqual({ offset: 0, limit: 4000 });

    const change = { submissionId: "one", expectedRevision, summary: "Reader", seeds: [] as unknown[] };
    closedRequest(normalizeOnboardingChange, change);
    accepts(normalizeOnboardingChange, { ...change, submissionId: "a".repeat(64) });
    for (const submissionId of ["", "a".repeat(65), 1]) refuses(normalizeOnboardingChange, { ...change, submissionId });
    refuses(normalizeOnboardingChange, { ...change, summary: "  " });
    refuses(normalizeOnboardingChange, { ...change, seeds: "none" });
    const seed = (index: number) => ({ kind: "fact", content: `Fact ${index}` });
    accepts(normalizeOnboardingChange, { ...change, seeds: list(4, seed) });
    refuses(normalizeOnboardingChange, { ...change, seeds: list(5, seed) });
    // Each seed is checked by itself, whatever else is right about it.
    closedRequest((item: never) => normalizeOnboardingChange({ ...change, seeds: [item] } as never), {
      kind: "preference",
      content: "Short answers",
    });
    refuses(normalizeOnboardingChange, { ...change, seeds: [{ kind: "rumour", content: "Fact" }] });
    boundedText(normalizeOnboardingChange, (content) => ({ ...change, seeds: [{ kind: "fact", content }] }), 4000);

    closedRequest(prepareOnboardingAnswers, {});
    for (const key of ["goals", "background", "explanationDepth", "language"])
      optionalText(prepareOnboardingAnswers, (value) => ({ [key]: value }), 3900);
    expect(prepareOnboardingAnswers({ language: "English", background: "Engineer", goals: "History" })).toEqual({
      summary: "背景：Engineer\n阅读目标：History\n语言：English",
      seeds: [
        { kind: "fact", content: "背景：Engineer" },
        { kind: "preference", content: "阅读目标：History" },
        { kind: "preference", content: "语言：English" },
      ],
    });
  });
});

describe("the interaction form", () => {
  const form = (field: object) => ({ title: "Choose", fields: [{ id: "answer", label: "Answer", ...field }] });

  test("what an assistant may ask", () => {
    closedRequest(validateInteractionForm, form({ kind: "text" }));
    boundedText(validateInteractionForm, (title) => ({ ...form({ kind: "text" }), title }), 300);
    boundedText(validateInteractionForm, (label) => form({ kind: "text", label }), 200);
    const text = (index: number) => ({ id: `f${index}`, label: "Field", kind: "text" });
    accepts(validateInteractionForm, { title: "Choose", fields: list(8, text) });
    refuses(validateInteractionForm, { title: "Choose", fields: list(9, text) });
    refuses(validateInteractionForm, { title: "Choose", fields: [] });
    refuses(validateInteractionForm, { title: "Choose", fields: [text(1), text(1)] });
    accepts(validateInteractionForm, form({ kind: "text", id: "a".repeat(64) }));
    for (const id of ["a".repeat(65), "1st", "constructor", ""])
      refuses(validateInteractionForm, form({ kind: "text", id }));
    for (const kind of ["text", "textarea"]) {
      wholeNumber(validateInteractionForm, (maxLength) => form({ kind, maxLength }), 1, 4000);
      accepts(validateInteractionForm, form({ kind, maxLength: 3, value: "abc" }));
      refuses(validateInteractionForm, form({ kind, maxLength: 3, value: "abcd" }));
      optionalText(validateInteractionForm, (value) => form({ kind, value }), 4000);
    }
    accepts(validateInteractionForm, form({ kind: "number", min: 1, max: 1, value: 1 }));
    for (const patch of [{ min: 2, max: 1 }, { min: 1, value: 0 }, { max: 1, value: 2 }, { min: "1" }, { value: "1" }])
      refuses(validateInteractionForm, form({ kind: "number", ...patch }));
    const options = (count: number) => list(count, (index) => ({ value: `v${index}`, label: `Option ${index}` }));
    accepts(validateInteractionForm, form({ kind: "select", options: options(32), value: "v31" }));
    refuses(validateInteractionForm, form({ kind: "select", options: options(33) }));
    refuses(validateInteractionForm, form({ kind: "select", options: [] }));
    refuses(validateInteractionForm, form({ kind: "select", options: options(2), value: "v2" }));
    const option = (patch: object) => form({ kind: "select", options: [{ value: "v", label: "Option", ...patch }] });
    boundedText(validateInteractionForm, (value) => option({ value }), 128);
    boundedText(validateInteractionForm, (label) => option({ label }), 200);
    refuses(validateInteractionForm, option({ hint: "x" }));
    refuses(validateInteractionForm, form({ kind: "checkbox", value: "on" }));
    refuses(validateInteractionForm, form({ kind: "checkbox", required: "yes" }));
    refuses(validateInteractionForm, form({ kind: "checkbox", options: [] }));
    refuses(validateInteractionForm, form({ kind: "date" }));
  });

  test("a form's encoded size", () => {
    const sized = (length: number) => {
      const fields = list(5, (index) => ({ id: `f${index}`, label: "Field", kind: "text", value: "" })) as {
        value: string;
      }[];
      const value = { title: "Choose", fields };
      let left = length - JSON.stringify(value).length;
      for (const field of fields) {
        const take = Math.min(left, 4000);
        field.value = "x".repeat(take);
        left -= take;
      }
      expect(left).toBe(0);
      return value;
    };
    accepts(validateInteractionForm, sized(16_384));
    refuses(validateInteractionForm, sized(16_385));
  });

  test("what the reader answered", () => {
    const answer = (field: object, value: unknown) =>
      validateInteractionFormValues(form(field) as InteractionForm, { answer: value });
    expect(answer({ kind: "text", required: true }, "  ")).toEqual({
      values: { answer: null },
      errors: { answer: "required" },
    });
    expect(answer({ kind: "text" }, "")).toEqual({ values: { answer: null }, errors: {} });
    expect(answer({ kind: "text", maxLength: 3 }, "abc")).toEqual({ values: { answer: "abc" }, errors: {} });
    expect(answer({ kind: "text", maxLength: 3 }, "abcd").errors).toEqual({ answer: "invalid" });
    expect(answer({ kind: "textarea" }, "x".repeat(4000)).errors).toEqual({});
    expect(answer({ kind: "textarea" }, "x".repeat(4001)).errors).toEqual({ answer: "invalid" });
    const range = { kind: "number", min: 1, max: 5 };
    for (const value of [1, 5]) expect(answer(range, value)).toEqual({ values: { answer: value }, errors: {} });
    for (const value of [0, 6, Number.NaN, "3"]) expect(answer(range, value).errors).toEqual({ answer: "invalid" });
    // Required means answered, not agreed to.
    expect(answer({ kind: "checkbox", required: true }, false)).toEqual({ values: { answer: false }, errors: {} });
    expect(answer({ kind: "checkbox" }, "yes").errors).toEqual({ answer: "invalid" });
    const select = { kind: "select", options: [{ value: "a", label: "A" }] };
    expect(answer(select, "a")).toEqual({ values: { answer: "a" }, errors: {} });
    expect(answer(select, "b").errors).toEqual({ answer: "invalid" });
    expect(validateInteractionFormValues(form({ kind: "text", required: true }) as InteractionForm, {}).errors).toEqual(
      {
        answer: "required",
      },
    );
    expect(() => validateInteractionFormValues(form({ kind: "text" }) as InteractionForm, { other: "x" })).toThrow();
    expect(() => validateInteractionFormValues(form({ kind: "text" }) as InteractionForm, null)).toThrow();
  });
});

describe("the host", () => {
  test("a command names a known action, and only the ones that open something take arguments", () => {
    closedRequest(normalizeHostCommandRequest, { id: "go-shelf" });
    refuses(normalizeHostCommandRequest, { id: "quit" });
    refuses(normalizeHostCommandRequest, { id: "go-shelf", args: {} });
    wholeNumber(
      normalizeHostCommandRequest,
      (expectedWorkspaceRevision) => ({ id: "go-shelf", expectedWorkspaceRevision }),
      0,
      Number.MAX_SAFE_INTEGER,
    );
    for (const [id, key] of [
      ["open-book", "bookId"],
      ["open-collection", "collectionId"],
    ] as const) {
      boundedText(normalizeHostCommandRequest, (value) => ({ id, args: { [key]: value } }), 256);
      refuses(normalizeHostCommandRequest, { id, args: { [key]: "x", extra: "y" } });
      for (const args of [undefined, null, []]) refuses(normalizeHostCommandRequest, { id, args });
      expect(normalizeHostCommandRequest({ id, args: { [key]: "x" }, expectedWorkspaceRevision: 3 })).toEqual({
        id,
        args: { [key]: "x" },
        expectedWorkspaceRevision: 3,
      } as never);
    }
  });

  test("the clipboard, links and exported files", () => {
    optionalText(normalizeClipboardText, (text) => text, 1_000_000);
    const url = (length: number) => `https://example.com/${"a".repeat(length - 20)}`;
    accepts(normalizeExternalUrl, url(8192));
    refuses(normalizeExternalUrl, url(8193));
    for (const bad of ["", "ftp://example.com", "https://me@example.com", "https://:pw@example.com", "https://a b", 1])
      refuses(normalizeExternalUrl, bad);
    expect(normalizeExternalUrl("http://example.com")).toBe("http://example.com/");
    const file = { filename: "notes.md", byteLength: 1 };
    closedRequest(normalizeHostExportDescription, file);
    boundedText(normalizeHostExportDescription, (filename) => ({ ...file, filename }), 256);
    wholeNumber(normalizeHostExportDescription, (byteLength) => ({ ...file, byteLength }), 0, 64 * 1024 * 1024);
    accepts(normalizeHostExportDescription, { ...file, mimeType: "x".repeat(256) });
    for (const mimeType of ["x".repeat(257), "text/plain\r\nx: y", 1])
      refuses(normalizeHostExportDescription, { ...file, mimeType });
  });

  test("a download", () => {
    const file = { url: "https://example.com/a.epub", name: "a.epub" };
    closedRequest(resourceDownloadInput, file);
    boundedText(resourceDownloadInput, (name) => ({ ...file, name }), 256);
    for (const name of [".", "..", "a/b", "a\\b", "a\u0000"]) refuses(resourceDownloadInput, { ...file, name });
    const url = (length: number) => `https://example.com/${"a".repeat(length - 20)}`;
    accepts(resourceDownloadInput, { ...file, url: url(2048) });
    refuses(resourceDownloadInput, { ...file, url: url(2049) });
    // Within the limit as written, past it once encoded.
    refuses(resourceDownloadInput, { ...file, url: `https://example.com/${"é".repeat(1000)}` });
    for (const bad of [
      "http://example.com/a",
      "https://me@example.com/a",
      "https://:pw@example.com/a",
      "https://example.com/a#b",
      "a",
    ])
      refuses(resourceDownloadInput, { ...file, url: bad });
    expect(resourceDownloadInput(file)).toEqual(file);
  });

  test("plugin directories", () => {
    for (const contract of [normalizePluginDirectoryQuery, normalizePluginContributionQuery]) {
      closedRequest(contract, {});
      wholeNumber(contract, (limit) => ({ limit }), 1, 100);
      wholeNumber(contract, (offset) => ({ offset }), 0, Number.MAX_SAFE_INTEGER);
      optionalText(contract, (search) => ({ search }), 200);
      expect((contract as Contract)({ search: " Dict " } as never)).toEqual({ search: "dict", offset: 0, limit: 50 });
    }
    accepts(normalizePluginContributionQuery, { pluginId: "x".repeat(256) });
    for (const query of [{ pluginId: "" }, { pluginId: "x".repeat(257) }, { point: "nowhere" }, { point: "toString" }])
      refuses(normalizePluginContributionQuery, query);
  });

  test("the window and the sync account", () => {
    closedRequest(normalizeHostWindowRequest, { action: "fullscreen", enabled: true });
    for (const action of ["minimize", "maximize", "restore"]) {
      closedRequest(normalizeHostWindowRequest, { action });
      refuses(normalizeHostWindowRequest, { action, enabled: true });
    }
    refuses(normalizeHostWindowRequest, { action: "fullscreen" });
    refuses(normalizeHostWindowRequest, { action: "close" });
    expect(normalizeHostWindowRequest({ action: "fullscreen", enabled: false })).toEqual({
      action: "fullscreen",
      enabled: false,
    });

    for (const action of ["connect", "disconnect", "delete-account", "upgrade", "billing"])
      expect(normalizeHostSyncFlow({ action } as never)).toEqual({ action } as never);
    refuses(normalizeHostSyncFlow, { action: "connect", unknownField: 1 });
    refuses(normalizeHostSyncFlow, { action: "sign-in" });
    refuses(normalizeHostSyncFlow, null);
    const connect = { action: "connect", transportRef: "x".repeat(256) } as const;
    expect(normalizeHostSyncFlow(connect)).toEqual(connect);
    for (const transportRef of ["", "x".repeat(257), 1])
      refuses(normalizeHostSyncFlow, { action: "connect", transportRef });
    refuses(normalizeHostSyncFlow, { action: "disconnect", transportRef: "x" });
  });

  test("schedules", () => {
    const deferred = { requestId: "r", delayMs: 1000, when: "any" };
    closedRequest(normalizeDeferredRequest, deferred);
    wholeNumber(normalizeDeferredRequest, (delayMs) => ({ ...deferred, delayMs }), 1000, 604_800_000);
    accepts(normalizeDeferredRequest, { ...deferred, requestId: "r".repeat(64), when: "idle" });
    for (const requestId of ["", "r".repeat(65), "a b", 1])
      refuses(normalizeDeferredRequest, { ...deferred, requestId });
    refuses(normalizeDeferredRequest, { ...deferred, when: "soon" });
    const control = { pluginId: "p", id: "s", action: "run" };
    closedRequest(normalizeScheduleControl, control);
    for (const action of ["pause", "resume"]) accepts(normalizeScheduleControl, { ...control, action });
    refuses(normalizeScheduleControl, { ...control, action: "delete" });
    for (const key of ["pluginId", "id"]) {
      accepts(normalizeScheduleControl, { ...control, [key]: "x".repeat(256) });
      for (const value of ["", "x".repeat(257), 1]) refuses(normalizeScheduleControl, { ...control, [key]: value });
    }
  });

  test("setting options", () => {
    const query = { path: "ai.model" };
    accepts(validateSettingsOptionsQuery, { path: "x".repeat(256) });
    for (const path of ["", "x".repeat(257), 1]) refuses(validateSettingsOptionsQuery, { path });
    optionalText(validateSettingsOptionsQuery, (search) => ({ ...query, search }), 120);
    wholeNumber(validateSettingsOptionsQuery, (limit) => ({ ...query, limit: limit ?? "none" }), 1, 100);
    for (const key of ["offset", "revision"])
      wholeNumber(
        validateSettingsOptionsQuery,
        (value) => ({ ...query, revision: 0, [key]: value ?? "none" }),
        0,
        Number.MAX_SAFE_INTEGER,
      );
    accepts(validateSettingsOptionsQuery, { ...query, offset: 0 });
    refuses(validateSettingsOptionsQuery, { ...query, offset: 1 });
    for (const target of [{ kind: "global" }, { kind: "book", bookId: "b" }])
      accepts(validateSettingsOptionsQuery, { ...query, target });
    for (const target of [null, { kind: "shelf" }, { kind: "book" }, { kind: "book", bookId: " " }])
      refuses(validateSettingsOptionsQuery, { ...query, target });
  });

  test("the workspace", () => {
    wholeNumber(normalizeWorkspaceQuery, (limit) => ({ limit: limit ?? "none" }), 1, 1000);
    boundedText(normalizeWorkspaceQuery, (selectionAfter) => ({ selectionAfter }), 256);
    expect(normalizeWorkspaceQuery()).toEqual({ limit: 100 });
    for (const surface of ["agent", "stats", "annotations"])
      expect(normalizeWorkspaceTarget({ surface } as never)).toEqual({ surface } as never);
    for (const junk of [null, [], { surface: "reader" }]) refuses(normalizeWorkspaceTarget, junk);
    optionalText(normalizeWorkspaceTarget, (query) => ({ surface: "search", query }), 4096);
    expect(normalizeWorkspaceTarget({ surface: "search" })).toEqual({ surface: "search", query: "" });
    expect(normalizeWorkspaceTarget({ surface: "settings" })).toEqual({ surface: "settings", section: "general" });
    const pluginSection = (id: string) => ({ surface: "settings", section: `plugin:${id}` });
    accepts(normalizeWorkspaceTarget, pluginSection("x".repeat(256)));
    for (const id of ["", " ", "x".repeat(257)]) refuses(normalizeWorkspaceTarget, pluginSection(id));
    refuses(normalizeWorkspaceTarget, { surface: "settings", section: "nowhere" });
    const shelf = (patch: object) => ({ surface: "shelf", ...patch });
    expect(normalizeWorkspaceTarget({ surface: "shelf" })).toEqual({ surface: "shelf", collectionId: null });
    accepts(normalizeWorkspaceTarget, shelf({ collectionId: "x".repeat(256) }));
    for (const collectionId of ["", "x".repeat(257)]) refuses(normalizeWorkspaceTarget, shelf({ collectionId }));
    const books = (count: number) => list(count, (index) => `book-${index}`);
    accepts(normalizeWorkspaceTarget, shelf({ selection: { active: true, bookIds: books(1000) } }));
    refuses(normalizeWorkspaceTarget, shelf({ selection: { active: true, bookIds: books(1001) } }));
    accepts(normalizeWorkspaceTarget, shelf({ selection: { active: false, bookIds: [] } }));
    refuses(normalizeWorkspaceTarget, shelf({ selection: { active: false, bookIds: ["b"] } }));
    for (const selection of [null, { active: "yes", bookIds: [] }, { active: true }, { active: true, bookIds: [""] }])
      refuses(normalizeWorkspaceTarget, shelf({ selection }));
    expect(normalizeWorkspaceTarget({ surface: "shelf", selection: { active: true, bookIds: ["b", "b"] } })).toEqual({
      surface: "shelf",
      collectionId: null,
      selection: { active: true, bookIds: ["b"] },
    });
  });
});

describe("transactions and jobs", () => {
  test("what one transaction may change", () => {
    const metadata = { kind: "book.metadata", bookId: "b", patch: { title: "T" } };
    const one = (operation: object) => [operation];
    accepts(
      normalizeAtomicOperations,
      list(100, () => metadata),
    );
    refuses(
      normalizeAtomicOperations,
      list(101, () => metadata),
    );
    for (const junk of [[], null, [null], [{ kind: "book.delete" }]]) refuses(normalizeAtomicOperations, junk);
    accepts(normalizeAtomicOperations, one({ ...metadata, bookId: "x".repeat(1024) }));
    for (const bookId of ["", "x".repeat(1025), "a\nb"])
      refuses(normalizeAtomicOperations, one({ ...metadata, bookId }));
    const patched = (patch: object) => one({ ...metadata, patch });
    accepts(normalizeAtomicOperations, patched({ title: "x".repeat(2000), author: "x".repeat(2000) }));
    accepts(normalizeAtomicOperations, patched({ author: "" }));
    for (const patch of [{}, { title: "" }, { title: "x".repeat(2001) }, { author: "x".repeat(2001) }, { isbn: "1" }])
      refuses(normalizeAtomicOperations, patched(patch));

    const change = { path: "ai.model", value: null };
    const settings = (changes: unknown) => one({ kind: "settings", changes });
    accepts(normalizeAtomicOperations, settings(list(100, () => change)));
    refuses(normalizeAtomicOperations, settings(list(101, () => change)));
    refuses(normalizeAtomicOperations, settings([]));
    accepts(normalizeAtomicOperations, settings([{ ...change, path: "x".repeat(256) }]));
    refuses(normalizeAtomicOperations, settings([{ ...change, path: "x".repeat(257) }]));
    refuses(normalizeAtomicOperations, settings([{ path: "ai.model" }]));
    for (const target of [{ kind: "global" }, { kind: "all-books" }, { kind: "book", bookId: "b" }])
      accepts(normalizeAtomicOperations, settings([{ ...change, target }]));
    for (const target of [null, { kind: "shelf" }, { kind: "book" }, { kind: "global", bookId: "b" }])
      refuses(normalizeAtomicOperations, settings([{ ...change, target }]));

    const put = { kind: "document.put", collection: "notes", id: "n", bookId: null, data: null };
    accepts(normalizeAtomicOperations, one(put));
    accepts(
      normalizeAtomicOperations,
      one({ ...put, collection: "x".repeat(64), anchor: "x".repeat(16384), bookId: "b" }),
    );
    for (const patch of [
      { collection: "x".repeat(65) },
      { collection: "Notes" },
      { anchor: "x".repeat(16385) },
      { bookId: "" },
      { expectedRevision: hex(31) },
      { note: "x" },
    ])
      refuses(normalizeAtomicOperations, one({ ...put, ...patch }));
    const { data: _data, ...withoutData } = put;
    refuses(normalizeAtomicOperations, one(withoutData));
    for (const kind of ["document.delete", "document.check"]) {
      accepts(normalizeAtomicOperations, one({ kind, collection: "notes", id: "n", expectedRevision: hex(32) }));
      accepts(normalizeAtomicOperations, one({ kind, collection: "notes", id: "n", expectedRevision: null }));
      refuses(normalizeAtomicOperations, one({ kind, collection: "notes", id: "n", data: null }));
    }
  });

  test("a durable job", () => {
    const step = { id: "one", kind: "library.text.prepare", bookId: "b", options: {} };
    const plan = (...steps: object[]) => ({ title: "Prepare", steps });
    closedRequest(normalizeDurableJobPlan, plan(step));
    boundedText(normalizeDurableJobPlan, (title) => ({ title, steps: [step] }), 160);
    boundedText(normalizeDurableJobPlan, (id) => plan({ ...step, id }), 64);
    boundedText(normalizeDurableJobPlan, (bookId) => plan({ ...step, bookId }), 1024);
    accepts(normalizeDurableJobPlan, { title: "Prepare", steps: list(32, (index) => ({ ...step, id: `s${index}` })) });
    refuses(normalizeDurableJobPlan, { title: "Prepare", steps: list(33, (index) => ({ ...step, id: `s${index}` })) });
    refuses(normalizeDurableJobPlan, plan());
    refuses(normalizeDurableJobPlan, plan(step, step));
    refuses(normalizeDurableJobPlan, plan({ ...step, mode: "rebuild" }));
    const graph = { id: "two", kind: "book.graph", bookId: "b", mode: "rebuild", options: { maxChapters: 2 } };
    refuses(normalizeDurableJobPlan, plan({ ...graph, mode: "sometimes" }));
    const operations = [{ kind: "book.metadata", bookId: "b", patch: { title: "T" } }];
    refuses(normalizeDurableJobPlan, plan({ id: "three", kind: "transaction", operations: [] }));
    expect(
      normalizeDurableJobPlan({
        title: " Prepare ",
        steps: [step, graph, { id: "three", kind: "transaction", operations }],
      }),
    ).toEqual({
      title: "Prepare",
      steps: [
        { ...step, options: { rebuild: false, priority: "normal", timeoutMs: 1_800_000 } },
        graph,
        { id: "three", kind: "transaction", operations },
      ],
    } as never);
  });
});

describe("plugin services", () => {
  test("a service directory page", () => {
    closedRequest(normalizePluginServiceQuery, {});
    wholeNumber(normalizePluginServiceQuery, (limit) => ({ limit: limit ?? "none" }), 1, 50);
    wholeNumber(normalizePluginServiceQuery, (offset) => ({ offset: offset ?? "none" }), 0, 10_000);
    for (const key of ["pluginId", "id"]) {
      accepts(normalizePluginServiceQuery, { [key]: "a".repeat(64) });
      for (const value of ["", "a".repeat(65), "Upper", "-a", 1])
        refuses(normalizePluginServiceQuery, { [key]: value });
    }
    expect(normalizePluginServiceQuery()).toEqual({ offset: 0, limit: 20 });
    const asked = { pluginId: "dict", id: "lookup", offset: 4, limit: 5 };
    expect(normalizePluginServiceQuery(asked)).toEqual(asked);
  });

  test("a declaration", () => {
    const service = {
      id: "inspect",
      version: "1.0.0",
      title: "Inspect",
      description: "Inspect a book",
      scope: "book",
      permissions: [],
      input: { type: "null" },
      output: { type: "null" },
    };
    const declare = (patch: object) => [{ ...service, ...patch }];
    accepts(normalizePluginServices, undefined);
    accepts(
      normalizePluginServices,
      list(32, (index) => ({ ...service, id: `s${index}` })),
    );
    refuses(
      normalizePluginServices,
      list(33, (index) => ({ ...service, id: `s${index}` })),
    );
    boundedText(normalizePluginServices, (title) => declare({ title }), 200);
    boundedText(normalizePluginServices, (description) => declare({ description }), 2000);
    accepts(normalizePluginServices, declare({ version: `1.0.0-${"a".repeat(122)}` }));
    for (const version of [`1.0.0-${"a".repeat(123)}`, "1.0", "v1.0.0"])
      refuses(normalizePluginServices, declare({ version }));
    refuses(normalizePluginServices, declare({ scope: "shelf" }));
    refuses(normalizePluginServices, declare({ extra: 1 }));
  });

  test("a schema", () => {
    const schema = normalizePluginServiceSchema;
    boundedText(schema, (description) => ({ type: "null", description }), 512);
    const nested = (depth: number): unknown =>
      depth === 0 ? { type: "null" } : { type: "array", items: nested(depth - 1) };
    accepts(schema, nested(12));
    refuses(schema, nested(13));
    const any = (count: number) => ({ anyOf: list(count, () => ({ type: "null" })) });
    accepts(schema, any(8));
    refuses(schema, any(9));
    refuses(schema, any(0));
    const object = (count: number) => ({
      type: "object",
      properties: Object.fromEntries(list(count, (index) => [`p${index}`, { type: "null" }]) as [string, unknown][]),
      additionalProperties: false,
    });
    accepts(schema, object(128));
    refuses(schema, object(129));
    refuses(schema, { ...object(1), required: ["p0", "p0"] });
    refuses(schema, { ...object(1), required: "p0" });
    wholeNumber(schema, (maxItems) => ({ type: "array", items: { type: "null" }, maxItems }), 0, 1000);
    wholeNumber(schema, (maxLength) => ({ type: "string", maxLength }), 0, 262_144);
    accepts(schema, { type: "string", enum: list(100, (index) => `v${index}`) });
    refuses(schema, { type: "string", enum: list(101, (index) => `v${index}`) });
    refuses(schema, { type: "string", enum: [] });
    accepts(schema, { type: "string", enum: ["x".repeat(1024)] });
    refuses(schema, { type: "string", enum: ["x".repeat(1025)] });
    for (const type of ["number", "integer"]) {
      accepts(schema, { type, minimum: 1, maximum: 1 });
      refuses(schema, { type, minimum: 2, maximum: 1 });
      refuses(schema, { type, minimum: "1" });
    }
    refuses(schema, { type: "toString" });
  });

  test("a value is held to its schema's limits, and to defaults where it names none", () => {
    const holds = (schema: object, value: unknown) => {
      try {
        validatePluginServiceValue(schema as never, value);
        return true;
      } catch {
        return false;
      }
    };
    const between = { type: "integer", minimum: 1, maximum: 3 };
    expect([0, 1, 3, 4, 1.5].map((value) => holds(between, value))).toEqual([false, true, true, false, false]);
    expect(holds({ type: "number", minimum: 1 }, 1.5)).toBe(true);
    expect(["ab", "abc"].map((value) => holds({ type: "string", maxLength: 2 }, value))).toEqual([true, false]);
    expect([262_144, 262_145].map((length) => holds({ type: "string" }, "x".repeat(length)))).toEqual([true, false]);
    expect(["a", "b"].map((value) => holds({ type: "string", enum: ["a"] }, value))).toEqual([true, false]);
    const items = { type: "array", items: { type: "null" } };
    expect([[null], [null, null]].map((value) => holds({ ...items, maxItems: 1 }, value))).toEqual([true, false]);
    expect(
      [1000, 1001].map((length) =>
        holds(
          items,
          list(length, () => null),
        ),
      ),
    ).toEqual([true, false]);
    const either = { anyOf: [{ type: "null" }, { type: "boolean" }] };
    expect([null, true, 1].map((value) => holds(either, value))).toEqual([true, true, false]);
  });

  test("a call", () => {
    const service = { pluginId: "dict", id: "lookup", version: "1.0.0", generation: "g" };
    const call = (patch: object) => ({ service: { ...service, ...patch }, input: null });
    closedRequest(normalizePluginServiceCall, call({}));
    boundedText(normalizePluginServiceCall, (version) => call({ version }), 128);
    boundedText(normalizePluginServiceCall, (generation) => call({ generation }), 80);
    boundedText(normalizePluginServiceCall, (bookId) => ({ ...call({}), bookId }), 256);
    refuses(normalizePluginServiceCall, call({ extra: 1 }));
    refuses(normalizePluginServiceCall, { service });
    expect(normalizePluginServiceCall(call({}))).toEqual({ service, input: null });
  });
});

test("a plugin's asset budgets are the ones native storage holds it to (plugin_assets.rs)", () => {
  expect([PLUGIN_ASSET_MAX_BYTES, PLUGIN_ASSET_TOTAL_BYTES, PLUGIN_ASSET_MAX_COUNT]).toEqual([
    64 * 1024 * 1024,
    512 * 1024 * 1024,
    256,
  ]);
});
