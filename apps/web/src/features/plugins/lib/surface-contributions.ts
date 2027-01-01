/**
 * What plugins have to say in the app's own places: the reader's strips, its
 * contents, the shelf, and blocks on the pages. Registrations and answers are
 * checked here; what comes out is short plain text, or a view, for the host's
 * surfaces to draw.
 */
import { invalidInput, normalizeNamed, requireCallback, requireStrictId } from "./contribution-input";
import { normalizeActionState } from "./plugin-action-state";
import type {
  PluginBlockDeclaration,
  PluginBlockRegistration,
  PluginBookLabels,
  PluginContentsLabels,
  PluginReaderStatusItem,
  PluginSearchResult,
  PluginSearchSource,
  PluginShelfFacet,
  PluginShelfGroups,
} from "./plugin-types";

/** A label stands on one line beside something else: what does not fit there is not one. */
const MAX_LABEL_LENGTH = 120;
const MAX_GROUP_LABEL_LENGTH = 200;
const MAX_GROUPS = 5_000;
/** More than any window shows of a line. */
const MAX_RESULT_LENGTH = 300;

function normalizeProvider<
  T extends PluginReaderStatusItem | PluginContentsLabels | PluginBookLabels | PluginShelfFacet,
>(value: T, what: string): Pick<T, "id" | "title" | ("icon" & keyof T) | "state" | "provide"> {
  const { fields, named } = normalizeNamed<T>(value, what, requireStrictId);
  return { ...named, provide: requireCallback(fields.provide, `${what} provide()`) } as never;
}

export const normalizeReaderStatusItem = (value: PluginReaderStatusItem): PluginReaderStatusItem =>
  normalizeProvider(value, "Reader status item");
export const normalizeContentsLabels = (value: PluginContentsLabels): PluginContentsLabels =>
  normalizeProvider(value, "Contents labels");
export const normalizeBookLabels = (value: PluginBookLabels): PluginBookLabels =>
  normalizeProvider(value, "Book labels");
export const normalizeShelfFacet = (value: PluginShelfFacet): PluginShelfFacet =>
  normalizeProvider(value, "Shelf facet");

/** What stands behind a block the manifest declares, and that declaration. */
export function normalizeBlock(
  value: PluginBlockRegistration,
  declared: readonly PluginBlockDeclaration[] = [],
): PluginBlockDeclaration & PluginBlockRegistration {
  const fields: Partial<PluginBlockRegistration> = value && typeof value === "object" ? value : {};
  const id = requireStrictId(fields.id, "Block");
  const declaration = declared.find((block) => block.id === id);
  // The reader was told of every block before the plugin was installed.
  if (!declaration) throw invalidInput(`Block "${id}" is not declared in manifest.blocks`);
  return {
    ...declaration,
    ...(fields.state === undefined ? {} : { state: normalizeActionState(fields.state) }),
    view: requireCallback(fields.view, "Block view()"),
  };
}

export function normalizeSearchSource(value: PluginSearchSource): PluginSearchSource {
  const { fields, named } = normalizeNamed<PluginSearchSource>(value, "Search source", requireStrictId);
  return {
    ...named,
    search: requireCallback(fields.search, "Search source search()"),
    open: requireCallback(fields.open, "Search source open()"),
  };
}

/** What a source found: the first `limit`, each on one line, cut where that is too long. */
export function normalizeSearchResults(answer: unknown, limit: number): PluginSearchResult[] {
  if (!Array.isArray(answer)) throw invalidInput("A search source must answer with a list");
  const known = new Set<string>();
  return answer.slice(0, limit).map((result: Partial<PluginSearchResult> | null) => {
    const line = (text: unknown) => (typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "");
    const title = line(result?.title);
    const id = result?.id;
    if (typeof id !== "string" || !id || known.has(id) || !title)
      throw invalidInput("Each search result needs an id of its own and a title");
    known.add(id);
    const detail = line(result?.detail);
    return {
      id,
      title: title.slice(0, MAX_RESULT_LENGTH),
      ...(detail ? { detail: detail.slice(0, MAX_RESULT_LENGTH) } : {}),
      ...(typeof result?.icon === "string" && result.icon ? { icon: result.icon } : {}),
    };
  });
}

/** One line of plain text, or null when there is nothing in it. */
export function normalizeLabel(value: unknown, maxLength = MAX_LABEL_LENGTH): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw invalidInput("A label must be text");
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length > maxLength) throw invalidInput(`A label must be at most ${maxLength} characters`);
  return text || null;
}

/** Labels by id, for the ids that were asked about. */
export function normalizeLabels(answer: unknown, ids: readonly string[]): Record<string, string> {
  if (!answer || typeof answer !== "object" || Array.isArray(answer))
    throw invalidInput("Labels must be an object by id");
  return Object.fromEntries(
    ids.flatMap((id) => {
      const label = Object.hasOwn(answer, id) ? normalizeLabel((answer as Record<string, unknown>)[id]) : null;
      return label ? [[id, label] as const] : [];
    }),
  );
}

/** A facet's groups, and the books that were asked about in them. */
export function normalizeShelfGroups(answer: unknown, bookIds: readonly string[]): PluginShelfGroups {
  const { groups, books } = (answer ?? {}) as Partial<PluginShelfGroups>;
  if (!Array.isArray(groups) || groups.length > MAX_GROUPS || !books || typeof books !== "object")
    throw invalidInput(`A facet must answer with at most ${MAX_GROUPS} groups, and the groups of each book`);
  const known = new Set<string>();
  const shown = groups.map((group) => {
    const label = normalizeLabel(group?.label, MAX_GROUP_LABEL_LENGTH);
    if (typeof group?.id !== "string" || !group.id || known.has(group.id) || !label)
      throw invalidInput("Each group of a facet needs an id of its own and a label");
    known.add(group.id);
    return { id: group.id, label };
  });
  return {
    groups: shown,
    books: Object.fromEntries(
      bookIds.flatMap((bookId) => {
        const ids = Object.hasOwn(books, bookId) ? books[bookId] : undefined;
        if (ids === undefined) return [];
        if (!Array.isArray(ids) || ids.some((id) => !known.has(id)))
          throw invalidInput("A book of a facet must be in groups the facet lists");
        return ids.length ? [[bookId, [...new Set(ids)]] as const] : [];
      }),
    ),
  };
}
