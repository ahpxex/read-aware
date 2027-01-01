/** Runtime boundary for plugin-authored view declarations. */
import type {
  PluginAction,
  PluginBlock,
  PluginBlockName,
  PluginColumnCell,
  PluginDetailControl,
  PluginDetailView,
  PluginDictionaryEntry,
  PluginFormField,
  PluginFormView,
  PluginListAccessory,
  PluginListItem,
  PluginListSearch,
  PluginListThumbnail,
  PluginListView,
  PluginViewPagination,
  PluginTableView,
  PluginTableRow,
  PluginTreeView,
  PluginTreeNode,
  PluginImageView,
  PluginEditorView,
  PluginDrawing,
  PluginMetadataItem,
  PluginText,
  PluginView,
} from "./plugin-types";
import { APP_BLOCKS, isCalendarDate, isTimeOfDay, type AppBlockName } from "@read-aware/core";
import { bindPluginImageOwner } from "./plugin-image-owner";
import {
  bindPluginDrawingOwner,
  isDrawingPage,
  DRAWING_DATA_LIMIT,
  DRAWING_HEIGHT,
  drawingData,
} from "./plugin-drawing";

const MAX_DEPTH = 6;
const MAX_BLOCKS = 120;
// List bodies render windowed (VirtualRows), so a large list is a memory
// bound, not a DOM one — a saved-word notebook legitimately holds thousands.
// The cap stays only as a runaway sanity limit.
const MAX_LIST_ITEMS = 50_000;
const MAX_TABLE_COLUMNS = 16;
const MAX_TABLE_ROWS = 200;
const MAX_FORM_FIELDS = 40;
/** A multiChoice field renders every option as a checkbox, so its list stays short. */
const MAX_MULTI_CHOICE_OPTIONS = 100;
const MAX_ACTIONS = 20;
const MAX_DETAIL_CONTROLS = 8;
const MAX_CONTROL_OPTIONS = 30;
const MAX_EDITOR_LENGTH = 100_000;
/** A chapter is a few hundred sentences. */
const MAX_PARALLEL_PARTS = 1000;

export class PluginViewError extends Error {}

/** Apply untrusted plugin navigation without leaking stack mutation into UI code. */
export function navigatePluginViewStack(
  previous: PluginView[],
  next: PluginView,
  navigation: unknown = "push",
): PluginView[] {
  if (navigation === "reset") return [next];
  if (navigation === "replace") return [...previous.slice(0, -1), next];
  if (navigation === "push") return [...previous, next];
  throw new PluginViewError(`unknown plugin navigation mode: ${String(navigation)}`);
}

function record(value: unknown, context: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new PluginViewError(`${context} must be an object`);
  }
  return value as Record<string, unknown>;
}

function string(value: unknown, context: string, optional = false): string | undefined {
  if (value == null && optional) return undefined;
  if (typeof value !== "string") throw new PluginViewError(`${context} must be a string`);
  return value;
}

function boolean(value: unknown, context: string): boolean {
  if (typeof value !== "boolean") throw new PluginViewError(`${context} must be a boolean`);
  return value;
}

function finiteNumber(value: unknown, context: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new PluginViewError(`${context} must be a finite number`);
  }
  return value;
}

function array(value: unknown, context: string, max: number): unknown[] {
  if (!Array.isArray(value)) throw new PluginViewError(`${context} must be an array`);
  if (value.length > max) throw new PluginViewError(`${context} exceeds the ${max}-item limit`);
  return value;
}

function oneOf<T extends string | number>(value: unknown, allowed: readonly T[], fallback: T, context: string): T {
  if (value == null) return fallback;
  if (!allowed.includes(value as T)) {
    throw new PluginViewError(`${context} must be one of: ${allowed.join(", ")}`);
  }
  return value as T;
}

function normalizeAction(input: unknown, context: string): PluginAction {
  const value = record(input, context);
  if (typeof value.run !== "function") throw new PluginViewError(`${context}.run must be a function`);
  return {
    id: string(value.id, `${context}.id`)!,
    label: string(value.label, `${context}.label`)!,
    icon: string(value.icon, `${context}.icon`, true),
    variant: oneOf(value.variant, ["solid", "outline", "ghost", "danger"] as const, "outline", `${context}.variant`),
    priority:
      value.priority === undefined
        ? undefined
        : oneOf(value.priority, ["primary", "secondary"] as const, "primary", `${context}.priority`),
    disabled: value.disabled === undefined ? undefined : boolean(value.disabled, `${context}.disabled`),
    run: value.run as PluginAction["run"],
  };
}

function normalizeListSearch(input: unknown, context: string): PluginListSearch {
  const value = record(input, context);
  if (typeof value.onQuery !== "function") throw new PluginViewError(`${context}.onQuery must be a function`);
  return {
    placeholder: string(value.placeholder, `${context}.placeholder`, true),
    autoFocus: value.autoFocus === undefined ? undefined : boolean(value.autoFocus, `${context}.autoFocus`),
    onQuery: value.onQuery as PluginListSearch["onQuery"],
  };
}

function normalizeActions(value: unknown, context: string): PluginAction[] {
  return array(value, context, MAX_ACTIONS).map((action, index) => normalizeAction(action, `${context}[${index}]`));
}

function normalizeDetailControl(input: unknown, context: string): PluginDetailControl {
  const value = record(input, context);
  const kind = string(value.kind, `${context}.kind`);
  if (kind !== "select") {
    throw new PluginViewError(`${context}.kind "${kind}" is not supported`);
  }
  if (typeof value.onChange !== "function") {
    throw new PluginViewError(`${context}.onChange must be a function`);
  }
  const options = array(value.options, `${context}.options`, MAX_CONTROL_OPTIONS).map((option, index) => {
    const entry = record(option, `${context}.options[${index}]`);
    return {
      value: string(entry.value, `${context}.options[${index}].value`)!,
      label: string(entry.label, `${context}.options[${index}].label`)!,
    };
  });
  if (options.length === 0) {
    throw new PluginViewError(`${context}.options must contain at least one option`);
  }
  const selectedValue = string(value.value, `${context}.value`)!;
  if (!options.some((option) => option.value === selectedValue)) {
    throw new PluginViewError(`${context}.value must match one of its options`);
  }
  return {
    kind,
    id: string(value.id, `${context}.id`)!,
    label: string(value.label, `${context}.label`)!,
    value: selectedValue,
    icon: string(value.icon, `${context}.icon`, true),
    options,
    onChange: value.onChange as PluginDetailControl["onChange"],
  };
}

function normalizeDetailControls(value: unknown, context: string): PluginDetailControl[] {
  return array(value, context, MAX_DETAIL_CONTROLS).map((control, index) =>
    normalizeDetailControl(control, `${context}[${index}]`),
  );
}

function normalizeListAccessory(input: unknown, context: string): PluginListAccessory {
  const value = record(input, context);
  const kind = string(value.kind, `${context}.kind`);
  if (kind === "text" || kind === "tag") {
    return { kind, text: string(value.text, `${context}.text`)! };
  }
  if (kind === "icon") {
    return {
      kind,
      icon: string(value.icon, `${context}.icon`)!,
      label: string(value.label, `${context}.label`, true),
    };
  }
  throw new PluginViewError(`${context}.kind is not supported`);
}

function normalizeListThumbnail(input: unknown, context: string): PluginListThumbnail {
  const value = record(input, context);
  const resourceId = string(value.resourceId, `${context}.resourceId`)!;
  if (!resourceId.trim() || resourceId.length > 256)
    throw new PluginViewError(`${context}.resourceId must be a bounded resource ID`);
  const thumbnail: PluginListThumbnail = {
    resourceId,
    alt: string(value.alt, `${context}.alt`)!,
  };
  bindPluginImageOwner(input as object, thumbnail);
  return thumbnail;
}

function normalizeListItem(input: unknown, context: string): PluginListItem {
  const value = record(input, context);
  if (value.onSelect != null && typeof value.onSelect !== "function") {
    throw new PluginViewError(`${context}.onSelect must be a function`);
  }
  return {
    id: string(value.id, `${context}.id`)!,
    title: string(value.title, `${context}.title`)!,
    subtitle: string(value.subtitle, `${context}.subtitle`, true),
    thumbnail: value.thumbnail == null ? undefined : normalizeListThumbnail(value.thumbnail, `${context}.thumbnail`),
    timestamp: string(value.timestamp, `${context}.timestamp`, true),
    icon: string(value.icon, `${context}.icon`, true),
    presentation:
      value.presentation == null
        ? undefined
        : oneOf(value.presentation, ["push", "dialog"] as const, "push", `${context}.presentation`),
    keywords:
      value.keywords == null
        ? undefined
        : array(value.keywords, `${context}.keywords`, 40).map(
            (keyword, index) => string(keyword, `${context}.keywords[${index}]`)!,
          ),
    accessories:
      value.accessories == null
        ? undefined
        : array(value.accessories, `${context}.accessories`, 6).map((accessory, index) =>
            normalizeListAccessory(accessory, `${context}.accessories[${index}]`),
          ),
    onSelect: value.onSelect as PluginListItem["onSelect"],
    ...(typeof value.current === "boolean" ? { current: value.current } : {}),
  };
}

function normalizeListView(input: Record<string, unknown>, context: string): PluginListView {
  const view: PluginListView = {
    kind: "list",
    title: string(input.title, `${context}.title`, true),
    items: array(input.items, `${context}.items`, MAX_LIST_ITEMS).map((item, index) =>
      normalizeListItem(item, `${context}.items[${index}]`),
    ),
    actions: input.actions == null ? undefined : normalizeActions(input.actions, `${context}.actions`),
    emptyText: string(input.emptyText, `${context}.emptyText`, true),
    searchable: input.searchable === true,
    searchPlaceholder: string(input.searchPlaceholder, `${context}.searchPlaceholder`, true),
    search: input.search == null ? undefined : normalizeListSearch(input.search, `${context}.search`),
    timeline: input.timeline === true,
    density:
      input.density == null
        ? undefined
        : oneOf(input.density, ["standard", "compact"] as const, "standard", `${context}.density`),
    pagination: normalizePagination(input.pagination, `${context}.pagination`),
  };
  if (view.search && view.searchable) throw new PluginViewError(`${context}.search cannot be combined with searchable`);
  return view;
}

function normalizePagination(input: unknown, context: string): PluginViewPagination | undefined {
  if (input == null) return undefined;
  const value = record(input, context);
  const positiveInteger = (input: unknown, key: string): number => {
    const number = finiteNumber(input, `${context}.${key}`);
    if (!Number.isSafeInteger(number) || number < 1)
      throw new PluginViewError(`${context}.${key} must be a positive safe integer`);
    return number;
  };
  const page = positiveInteger(value.page, "page");
  const pageCount = value.pageCount == null ? undefined : positiveInteger(value.pageCount, "pageCount");
  if (pageCount !== undefined && page > pageCount) throw new PluginViewError(`${context}.page exceeds pageCount`);
  for (const key of ["onPrevious", "onNext"] as const) {
    if (value[key] != null && typeof value[key] !== "function")
      throw new PluginViewError(`${context}.${key} must be a function`);
  }
  if (page === 1 && value.onPrevious != null) throw new PluginViewError(`${context}.onPrevious cannot precede page 1`);
  if (pageCount === page && value.onNext != null)
    throw new PluginViewError(`${context}.onNext cannot exceed pageCount`);
  return {
    page,
    pageCount,
    onPrevious: value.onPrevious as PluginViewPagination["onPrevious"],
    onNext: value.onNext as PluginViewPagination["onNext"],
  };
}

function normalizeTableView(input: Record<string, unknown>, context: string): PluginTableView {
  const columnIds = new Set<string>();
  const columns = array(input.columns, `${context}.columns`, MAX_TABLE_COLUMNS).map((input, index) => {
    const path = `${context}.columns[${index}]`;
    const value = record(input, path);
    const id = string(value.id, `${path}.id`)!;
    if (!id || columnIds.has(id)) throw new PluginViewError(`${path}.id must be nonempty and unique`);
    columnIds.add(id);
    return {
      id,
      label: string(value.label, `${path}.label`)!,
      align: oneOf(value.align, ["start", "end"] as const, "start", `${path}.align`),
      sortable: value.sortable === true,
    };
  });
  if (!columns.length) throw new PluginViewError(`${context}.columns must not be empty`);
  let sort: PluginTableView["sort"];
  if (input.sort != null) {
    const value = record(input.sort, `${context}.sort`);
    if (typeof value.onChange !== "function") throw new PluginViewError(`${context}.sort.onChange must be a function`);
    sort = { onChange: value.onChange as NonNullable<PluginTableView["sort"]>["onChange"] };
    if (value.value != null) {
      const current = record(value.value, `${context}.sort.value`);
      const column = string(current.column, `${context}.sort.value.column`)!;
      if (!columns.some((entry) => entry.id === column && entry.sortable))
        throw new PluginViewError(`${context}.sort.value.column must name a sortable column`);
      if (current.direction == null) throw new PluginViewError(`${context}.sort.value.direction is required`);
      sort.value = {
        column,
        direction: oneOf(
          current.direction,
          ["ascending", "descending"] as const,
          "ascending",
          `${context}.sort.value.direction`,
        ),
      };
    }
  }
  if (!sort && columns.some((column) => column.sortable))
    throw new PluginViewError(`${context}.sort is required for sortable columns`);
  const rowIds = new Set<string>();
  const rows = array(input.rows, `${context}.rows`, MAX_TABLE_ROWS).map((input, index): PluginTableRow => {
    const path = `${context}.rows[${index}]`;
    const value = record(input, path);
    const id = string(value.id, `${path}.id`)!;
    if (!id || rowIds.has(id)) throw new PluginViewError(`${path}.id must be nonempty and unique`);
    rowIds.add(id);
    const cells = record(value.cells, `${path}.cells`);
    if (Object.keys(cells).length !== columns.length || Object.keys(cells).some((key) => !columnIds.has(key))) {
      throw new PluginViewError(`${path}.cells must match the declared columns`);
    }
    const normalizedCells = Object.fromEntries(
      columns.map(({ id }) => {
        const cell = cells[id];
        if (cell !== null && typeof cell !== "string" && (typeof cell !== "number" || !Number.isFinite(cell))) {
          throw new PluginViewError(`${path}.cells.${id} must be text, a finite number, or null`);
        }
        return [id, cell as string | number | null];
      }),
    );
    if (value.onSelect != null && typeof value.onSelect !== "function")
      throw new PluginViewError(`${path}.onSelect must be a function`);
    return {
      id,
      label: string(value.label, `${path}.label`)!,
      cells: normalizedCells,
      presentation: oneOf(value.presentation, ["push", "dialog"] as const, "push", `${path}.presentation`),
      onSelect: value.onSelect as PluginTableRow["onSelect"],
    };
  });
  return {
    kind: "table",
    title: string(input.title, `${context}.title`, true),
    columns,
    rows,
    sort,
    actions: input.actions == null ? undefined : normalizeActions(input.actions, `${context}.actions`),
    emptyText: string(input.emptyText, `${context}.emptyText`, true),
    pagination: normalizePagination(input.pagination, `${context}.pagination`),
  };
}

function normalizeTreeView(input: Record<string, unknown>, context: string): PluginTreeView {
  const ids = new Set<string>(),
    branches = new Set<string>();
  const nodes = (input: unknown, path: string, depth: number): PluginTreeNode[] => {
    const entries = array(input, path, 500);
    if (entries.length && depth > 12) throw new PluginViewError(`${path} exceeds 12 tree levels`);
    return entries.map((input, index) => {
      const entryPath = `${path}[${index}]`,
        value = record(input, entryPath);
      const id = string(value.id, `${entryPath}.id`)!;
      if (!id.trim() || ids.has(id))
        throw new PluginViewError(`${entryPath}.id must be nonempty and unique throughout the tree`);
      ids.add(id);
      if (ids.size > 500) throw new PluginViewError(`${context} exceeds 500 tree nodes`);
      const title = string(value.title, `${entryPath}.title`)!;
      if (!title.trim()) throw new PluginViewError(`${entryPath}.title must be nonempty`);
      if (value.onSelect != null && typeof value.onSelect !== "function")
        throw new PluginViewError(`${entryPath}.onSelect must be a function`);
      const children = value.children == null ? undefined : nodes(value.children, `${entryPath}.children`, depth + 1);
      if (children?.length) branches.add(id);
      return {
        id,
        title,
        subtitle: string(value.subtitle, `${entryPath}.subtitle`, true),
        icon: string(value.icon, `${entryPath}.icon`, true),
        children,
        presentation: oneOf(value.presentation, ["push", "dialog"] as const, "push", `${entryPath}.presentation`),
        onSelect: value.onSelect as PluginTreeNode["onSelect"],
      };
    });
  };
  const normalized = nodes(input.nodes, `${context}.nodes`, 1);
  const expandedIds =
    input.expandedIds == null
      ? undefined
      : array(input.expandedIds, `${context}.expandedIds`, 500).map(
          (id, index) => string(id, `${context}.expandedIds[${index}]`)!,
        );
  if (
    expandedIds &&
    (new Set(expandedIds).size !== expandedIds.length || expandedIds.some((id) => !branches.has(id)))
  ) {
    throw new PluginViewError(`${context}.expandedIds must name unique populated branches`);
  }
  const title = string(input.title, `${context}.title`)!;
  if (!title.trim()) throw new PluginViewError(`${context}.title must be nonempty`);
  return {
    kind: "tree",
    title,
    nodes: normalized,
    expandedIds,
    actions: input.actions == null ? undefined : normalizeActions(input.actions, `${context}.actions`),
    emptyText: string(input.emptyText, `${context}.emptyText`, true),
    pagination: normalizePagination(input.pagination, `${context}.pagination`),
  };
}

function normalizeImageView(input: Record<string, unknown>, context: string): PluginImageView {
  const resourceId = string(input.resourceId, `${context}.resourceId`)!;
  if (!resourceId.trim() || resourceId.length > 256)
    throw new PluginViewError(`${context}.resourceId must be a bounded resource ID`);
  const aspectRatio = input.aspectRatio == null ? 4 / 3 : finiteNumber(input.aspectRatio, `${context}.aspectRatio`);
  if (aspectRatio < 0.25 || aspectRatio > 4) throw new PluginViewError(`${context}.aspectRatio must be 0.25..4`);
  const view: PluginImageView = {
    kind: "image",
    resourceId,
    alt: string(input.alt, `${context}.alt`)!,
    aspectRatio,
    title: string(input.title, `${context}.title`, true),
    caption: string(input.caption, `${context}.caption`, true),
  };
  bindPluginImageOwner(input, view);
  return view;
}

function normalizeDrawing(input: Record<string, unknown>, context: string): PluginDrawing {
  if (!isDrawingPage(input.page)) throw new PluginViewError(`${context}.page must be an .html file of the package`);
  const title = string(input.title, `${context}.title`)!;
  if (!title.trim()) throw new PluginViewError(`${context}.title must be nonempty`);
  if (input.onMessage != null && typeof input.onMessage !== "function")
    throw new PluginViewError(`${context}.onMessage must be a function`);
  const data = input.data === undefined ? undefined : drawingData(input.data);
  if (input.data !== undefined && data === undefined)
    throw new PluginViewError(`${context}.data must be plain data of at most ${DRAWING_DATA_LIMIT} characters`);
  let height: PluginDrawing["height"];
  if (typeof input.height === "number") {
    height = finiteNumber(input.height, `${context}.height`);
    if (height < DRAWING_HEIGHT.min || height > DRAWING_HEIGHT.max)
      throw new PluginViewError(`${context}.height must be ${DRAWING_HEIGHT.min}..${DRAWING_HEIGHT.max}`);
  } else height = oneOf(input.height, ["content", "fill"] as const, "content", `${context}.height`);
  const view: PluginDrawing = {
    kind: "drawing",
    page: input.page,
    title,
    data,
    height,
    onMessage: (input.onMessage as PluginDrawing["onMessage"]) ?? undefined,
  };
  if (bindPluginDrawingOwner(input, view)?.allowed === false)
    throw new PluginViewError(`${context}: a drawing requires the ui:drawings permission`);
  return view;
}

function normalizeEditorView(input: Record<string, unknown>, context: string): PluginEditorView {
  if (typeof input.onSave !== "function") {
    throw new PluginViewError(`${context}.onSave must be a function`);
  }
  if (input.onCancel != null && typeof input.onCancel !== "function") {
    throw new PluginViewError(`${context}.onCancel must be a function`);
  }
  const value = string(input.value, `${context}.value`)!;
  const revision = string(input.revision, `${context}.revision`)!;
  if (!revision) throw new PluginViewError(`${context}.revision must be a non-empty opaque string`);
  const maxLength = finiteNumber(input.maxLength, `${context}.maxLength`);
  if (!Number.isSafeInteger(maxLength) || maxLength < 1 || maxLength > MAX_EDITOR_LENGTH) {
    throw new PluginViewError(`${context}.maxLength must be a positive safe integer up to ${MAX_EDITOR_LENGTH}`);
  }
  if (value.length > maxLength) {
    throw new PluginViewError(`${context}.value exceeds ${context}.maxLength`);
  }
  return {
    kind: "editor",
    title: string(input.title, `${context}.title`, true),
    label: pluginText(input.label, `${context}.label`),
    value,
    revision,
    maxLength,
    saveLabel: pluginText(input.saveLabel, `${context}.saveLabel`, true),
    cancelLabel: pluginText(input.cancelLabel, `${context}.cancelLabel`, true),
    onSave: input.onSave as PluginEditorView["onSave"],
    onCancel: input.onCancel as PluginEditorView["onCancel"],
  };
}

/**
 * Field copy accepts `PluginText`: a plain string, or a localized bundle
 * (`{ default, translations? }`) resolved against the app language at
 * render time.
 */
function pluginText(value: unknown, context: string): PluginText;
function pluginText(value: unknown, context: string, optional: true): PluginText | undefined;
function pluginText(value: unknown, context: string, optional = false): PluginText | undefined {
  if (value == null && optional) return undefined;
  if (typeof value === "string") return value;
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const bundle = value as { default?: unknown; translations?: unknown };
    if (typeof bundle.default === "string") {
      const translations = bundle.translations;
      if (translations == null) return { default: bundle.default };
      if (
        typeof translations === "object" &&
        translations !== null &&
        !Array.isArray(translations) &&
        Object.values(translations).every((entry) => typeof entry === "string")
      ) {
        return {
          default: bundle.default,
          translations: { ...(translations as Record<string, string>) },
        };
      }
    }
  }
  throw new PluginViewError(`${context} must be a string or localized text`);
}

function normalizeVisibleWhen(
  value: unknown,
  context: string,
): { field: string; equals: string | string[] } | undefined {
  if (value == null) return undefined;
  const condition = record(value, context);
  const field = string(condition.field, `${context}.field`)!;
  const equals = condition.equals;
  if (typeof equals === "string") return { field, equals };
  const values = array(equals, `${context}.equals`, 20).map(
    (entry, index) => string(entry, `${context}.equals[${index}]`)!,
  );
  if (values.length === 0) {
    throw new PluginViewError(`${context}.equals must not be empty`);
  }
  return { field, equals: values };
}

/** A text field's declared length limit: a positive safe integer, in UTF-16 code units. */
function normalizeMaxLength(value: unknown, context: string): number | undefined {
  if (value == null) return undefined;
  const maxLength = finiteNumber(value, context);
  if (!Number.isSafeInteger(maxLength) || maxLength < 1) {
    throw new PluginViewError(`${context} must be a positive safe integer`);
  }
  return maxLength;
}

/** A declared date bound: absent, or a real `YYYY-MM-DD` date. */
function calendarDate(value: unknown, context: string): string | undefined {
  if (value == null) return undefined;
  if (!isCalendarDate(value)) throw new PluginViewError(`${context} must be a YYYY-MM-DD date`);
  return value;
}

function normalizeFormField(input: unknown, context: string): PluginFormField {
  const value = record(input, context);
  const kind = string(value.kind, `${context}.kind`);
  const id = string(value.id, `${context}.id`)!;
  const label = pluginText(value.label, `${context}.label`);
  const visibleWhen = normalizeVisibleWhen(value.visibleWhen, `${context}.visibleWhen`);
  const base = visibleWhen ? { visibleWhen } : {};

  if (kind === "text") {
    const maxLength = normalizeMaxLength(value.maxLength, `${context}.maxLength`);
    return {
      ...base,
      kind,
      id,
      label,
      value: string(value.value, `${context}.value`, true),
      placeholder: pluginText(value.placeholder, `${context}.placeholder`, true),
      helperText: pluginText(value.helperText, `${context}.helperText`, true),
      inputMode: oneOf(value.inputMode, ["text", "email", "url", "password"] as const, "text", `${context}.inputMode`),
      ...(maxLength === undefined ? {} : { maxLength }),
    };
  }
  if (kind === "date") {
    const declared = string(value.value, `${context}.value`, true);
    const min = calendarDate(value.min, `${context}.min`);
    const max = calendarDate(value.max, `${context}.max`);
    if (min !== undefined && max !== undefined && min > max) {
      throw new PluginViewError(`${context}.min must not be later than ${context}.max`);
    }
    return {
      ...base,
      kind,
      id,
      label,
      // As with `time`, a junk date renders unset instead of failing the view.
      // A real date outside min/max is kept: the user sees it and the submit
      // reports the range, rather than the field silently forgetting it.
      value: isCalendarDate(declared) ? declared : undefined,
      helperText: pluginText(value.helperText, `${context}.helperText`, true),
      ...(min === undefined ? {} : { min }),
      ...(max === undefined ? {} : { max }),
    };
  }
  if (kind === "multiChoice") {
    const seen = new Set<string>();
    const options = array(value.options, `${context}.options`, MAX_MULTI_CHOICE_OPTIONS).map((option, index) => {
      const entry = record(option, `${context}.options[${index}]`);
      const optionValue = string(entry.value, `${context}.options[${index}].value`)!;
      if (seen.has(optionValue)) {
        throw new PluginViewError(`${context}.options[${index}].value must be unique`);
      }
      seen.add(optionValue);
      return { value: optionValue, label: pluginText(entry.label, `${context}.options[${index}].label`) };
    });
    let minSelected: number | undefined;
    if (value.minSelected != null) {
      minSelected = finiteNumber(value.minSelected, `${context}.minSelected`);
      if (!Number.isSafeInteger(minSelected) || minSelected < 0 || minSelected > options.length) {
        throw new PluginViewError(`${context}.minSelected must be an integer from 0 to the option count`);
      }
    }
    // Declared selections keep option order, each once; values naming no
    // option are dropped, as a junk time or date is.
    const declared =
      value.value == null
        ? undefined
        : new Set(
            array(value.value, `${context}.value`, MAX_MULTI_CHOICE_OPTIONS).map(
              (entry, index) => string(entry, `${context}.value[${index}]`)!,
            ),
          );
    return {
      ...base,
      kind,
      id,
      label,
      value: declared && options.map((option) => option.value).filter((option) => declared.has(option)),
      options,
      helperText: pluginText(value.helperText, `${context}.helperText`, true),
      ...(minSelected === undefined ? {} : { minSelected }),
    };
  }
  if (kind === "time") {
    const declared = string(value.value, `${context}.value`, true);
    const step = value.minuteStep == null ? undefined : finiteNumber(value.minuteStep, `${context}.minuteStep`);
    return {
      ...base,
      kind,
      id,
      label,
      // A junk time is dropped rather than rejected: the control renders
      // unset, which is honest, instead of failing the whole view.
      value: isTimeOfDay(declared) ? declared : undefined,
      helperText: pluginText(value.helperText, `${context}.helperText`, true),
      ...(step === undefined ? {} : { minuteStep: step }),
    };
  }
  if (kind === "textarea") {
    const rows = value.rows == null ? undefined : finiteNumber(value.rows, `${context}.rows`);
    const maxLength = normalizeMaxLength(value.maxLength, `${context}.maxLength`);
    return {
      ...base,
      kind,
      id,
      label,
      value: string(value.value, `${context}.value`, true),
      placeholder: pluginText(value.placeholder, `${context}.placeholder`, true),
      helperText: pluginText(value.helperText, `${context}.helperText`, true),
      rows: rows == null ? undefined : Math.min(20, Math.max(2, Math.floor(rows))),
      ...(maxLength === undefined ? {} : { maxLength }),
    };
  }
  if (kind === "number") {
    return {
      ...base,
      kind,
      id,
      label,
      value: value.value == null ? undefined : finiteNumber(value.value, `${context}.value`),
      helperText: pluginText(value.helperText, `${context}.helperText`, true),
      min: value.min == null ? undefined : finiteNumber(value.min, `${context}.min`),
      max: value.max == null ? undefined : finiteNumber(value.max, `${context}.max`),
      step: value.step == null ? undefined : finiteNumber(value.step, `${context}.step`),
    };
  }
  if (kind === "select" || kind === "choice") {
    const dynamicOptions = kind === "select" && value.dynamicOptions === true;
    // A dynamic select resolves its list at runtime; the static list may be
    // absent then, standing in only until (or unless) options resolve.
    const rawOptions = dynamicOptions && value.options == null ? [] : value.options;
    const options = array(rawOptions, `${context}.options`, 500).map((option, index) => {
      const entry = record(option, `${context}.options[${index}]`);
      return {
        value: string(entry.value, `${context}.options[${index}].value`)!,
        label: pluginText(entry.label, `${context}.options[${index}].label`),
        ...(kind === "choice" ? { icon: string(entry.icon, `${context}.options[${index}].icon`, true) } : {}),
      };
    });
    return {
      ...base,
      kind,
      id,
      label,
      value: string(value.value, `${context}.value`, true),
      options,
      ...(kind === "select"
        ? {
            helperText: pluginText(value.helperText, `${context}.helperText`, true),
            ...(dynamicOptions
              ? {
                  dynamicOptions: true,
                  // Opt-out only: a list is a catalog unless the plugin says
                  // it is the whole set.
                  ...(value.allowManualEntry === false ? { allowManualEntry: false } : {}),
                }
              : {}),
          }
        : {}),
    } as PluginFormField;
  }
  if (kind === "secret") {
    return {
      ...base,
      kind,
      id,
      label,
      placeholder: pluginText(value.placeholder, `${context}.placeholder`, true),
      helperText: pluginText(value.helperText, `${context}.helperText`, true),
    };
  }
  if (kind === "toggle" || kind === "checkbox") {
    return {
      ...base,
      kind,
      id,
      label,
      value: value.value === true,
      description: pluginText(value.description, `${context}.description`, true),
    } as PluginFormField;
  }
  throw new PluginViewError(`${context}.kind is not supported`);
}

function normalizeSecretsAdapter(value: unknown, context: string): PluginFormView["secrets"] {
  if (value == null) return undefined;
  const adapter = record(value, context);
  for (const method of ["has", "set", "remove"] as const) {
    if (typeof adapter[method] !== "function") {
      throw new PluginViewError(`${context}.${method} must be a function`);
    }
  }
  return adapter as PluginFormView["secrets"];
}

function normalizeFormView(input: Record<string, unknown>, context: string): PluginFormView {
  if (typeof input.onSubmit !== "function") {
    throw new PluginViewError(`${context}.onSubmit must be a function`);
  }
  if (input.resolveOptions != null && typeof input.resolveOptions !== "function") {
    throw new PluginViewError(`${context}.resolveOptions must be a function`);
  }
  return {
    kind: "form",
    title: string(input.title, `${context}.title`, true),
    fields: array(input.fields, `${context}.fields`, MAX_FORM_FIELDS).map((field, index) =>
      normalizeFormField(field, `${context}.fields[${index}]`),
    ),
    submitMode: oneOf(input.submitMode, ["explicit", "change"] as const, "explicit", `${context}.submitMode`),
    submitLabel: string(input.submitLabel, `${context}.submitLabel`, true),
    onSubmit: input.onSubmit as PluginFormView["onSubmit"],
    resolveOptions: input.resolveOptions as PluginFormView["resolveOptions"],
    secrets: normalizeSecretsAdapter(input.secrets, `${context}.secrets`),
  };
}

function normalizeMetadataItem(input: unknown, context: string): PluginMetadataItem {
  const value = record(input, context);
  const kind = string(value.kind, `${context}.kind`);
  if (kind === "divider") return { kind };
  if (kind === "label") {
    return {
      kind,
      label: string(value.label, `${context}.label`)!,
      value: string(value.value, `${context}.value`)!,
      icon: string(value.icon, `${context}.icon`, true),
    };
  }
  if (kind === "tags") {
    return {
      kind,
      label: string(value.label, `${context}.label`)!,
      values: array(value.values, `${context}.values`, 30).map(
        (tag, index) => string(tag, `${context}.values[${index}]`)!,
      ),
    };
  }
  throw new PluginViewError(`${context}.kind is not supported`);
}

function normalizeColumnCell(input: unknown, context: string, depth: number): PluginColumnCell {
  const value = record(input, context);
  const weight = value.weight == null ? undefined : finiteNumber(value.weight, `${context}.weight`);
  return {
    weight: weight == null ? undefined : Math.min(4, Math.max(0.25, weight)),
    minWidth: oneOf(value.minWidth, ["compact", "standard", "wide"] as const, "standard", `${context}.minWidth`),
    blocks: normalizeBlocks(value.blocks, `${context}.blocks`, depth + 1),
  };
}

function normalizeDictionaryEntry(input: unknown, context: string): PluginDictionaryEntry {
  const value = record(input, context);
  return {
    headword: string(value.headword, `${context}.headword`)!,
    pronunciation: string(value.pronunciation, `${context}.pronunciation`, true),
    gist: string(value.gist, `${context}.gist`, true),
    senses: array(value.senses, `${context}.senses`, 60).map((sense, index) => {
      const entry = record(sense, `${context}.senses[${index}]`);
      return {
        partOfSpeech: string(entry.partOfSpeech, `${context}.senses[${index}].partOfSpeech`)!,
        definition: string(entry.definition, `${context}.senses[${index}].definition`)!,
        examples: array(entry.examples, `${context}.senses[${index}].examples`, 30).map(
          (example, exampleIndex) => string(example, `${context}.senses[${index}].examples[${exampleIndex}]`)!,
        ),
      };
    }),
    etymology: string(value.etymology, `${context}.etymology`, true),
    contextualMeaning: string(value.contextualMeaning, `${context}.contextualMeaning`, true),
  };
}

function normalizeParallelText(
  value: Record<string, unknown>,
  context: string,
): Extract<PluginBlock, { kind: "parallelText" }> {
  let pick: Extract<PluginBlock, { kind: "parallelText" }>["pick"];
  if (value.pick != null) {
    const input = record(value.pick, `${context}.pick`);
    if (typeof input.onPick !== "function") throw new PluginViewError(`${context}.pick.onPick must be a function`);
    pick = {
      label: string(input.label, `${context}.pick.label`)!,
      onPick: input.onPick as NonNullable<typeof pick>["onPick"],
    };
  }
  const targetLanguage = string(value.targetLanguage, `${context}.targetLanguage`, true);
  return {
    kind: "parallelText",
    parts: array(value.parts, `${context}.parts`, MAX_PARALLEL_PARTS).map((input, index) => {
      const part = record(input, `${context}.parts[${index}]`);
      const target = string(part.target, `${context}.parts[${index}].target`, true);
      return {
        source: string(part.source, `${context}.parts[${index}].source`)!,
        ...(target === undefined ? {} : { target }),
      };
    }),
    pending: value.pending === true,
    ...(targetLanguage === undefined ? {} : { targetLanguage }),
    ...(pick ? { pick } : {}),
  };
}

function normalizeBlocks(value: unknown, context: string, depth: number): PluginBlock[] {
  if (depth > MAX_DEPTH) throw new PluginViewError(`${context} exceeds the ${MAX_DEPTH}-level limit`);
  return array(value, context, MAX_BLOCKS).map((block, index) => normalizeBlock(block, `${context}[${index}]`, depth));
}

function normalizeBlock(input: unknown, context: string, depth: number): PluginBlock {
  if (depth > MAX_DEPTH) throw new PluginViewError(`${context} exceeds the ${MAX_DEPTH}-level limit`);
  const value = record(input, context);
  const kind = string(value.kind, `${context}.kind`);

  if (kind === "markdown") return { kind, markdown: string(value.markdown, `${context}.markdown`)! };
  if (kind === "text") {
    return {
      kind,
      text: string(value.text, `${context}.text`)!,
      variant: oneOf(value.variant, ["body", "caption", "eyebrow", "heading"] as const, "body", `${context}.variant`),
      tone: oneOf(value.tone, ["default", "muted", "subtle"] as const, "default", `${context}.tone`),
    };
  }
  if (kind === "heading") {
    return {
      kind,
      text: string(value.text, `${context}.text`)!,
      caption: string(value.caption, `${context}.caption`, true),
    };
  }
  if (kind === "dictionary") {
    return { kind, entry: normalizeDictionaryEntry(value.entry, `${context}.entry`) };
  }
  if (kind === "keyValue") {
    return {
      kind,
      rows: array(value.rows, `${context}.rows`, 100).map((row, index) => {
        const entry = record(row, `${context}.rows[${index}]`);
        return {
          label: string(entry.label, `${context}.rows[${index}].label`)!,
          value: string(entry.value, `${context}.rows[${index}].value`)!,
        };
      }),
      layout: oneOf(value.layout, ["stacked", "inline"] as const, "inline", `${context}.layout`),
      columns: oneOf(value.columns, [1, 2, 3] as const, 1, `${context}.columns`),
    };
  }
  if (kind === "quote") {
    return {
      kind,
      text: string(value.text, `${context}.text`)!,
      caption: string(value.caption, `${context}.caption`, true),
    };
  }
  if (kind === "parallelText") return normalizeParallelText(value, context);
  if (kind === "actions") {
    return {
      kind,
      actions: normalizeActions(value.actions, `${context}.actions`),
      align: oneOf(value.align, ["start", "end"] as const, "start", `${context}.align`),
    };
  }
  if (kind === "metric") {
    return {
      kind,
      label: string(value.label, `${context}.label`)!,
      value: string(value.value, `${context}.value`)!,
      description: string(value.description, `${context}.description`, true),
    };
  }
  if (kind === "progress") {
    const progress = value.value === null ? null : finiteNumber(value.value, `${context}.value`);
    const max = value.max == null ? 100 : finiteNumber(value.max, `${context}.max`);
    if (max <= 0 || (progress !== null && (progress < 0 || progress > max)))
      throw new PluginViewError(`${context} progress must be within a positive maximum`);
    const label = string(value.label, `${context}.label`, true);
    if (label !== undefined && label.length > 512) throw new PluginViewError(`${context}.label exceeds 512 characters`);
    const action = value.cancel == null ? undefined : normalizeAction(value.cancel, `${context}.cancel`);
    if (action && (!action.id || action.id.length > 256 || !action.label.trim() || action.label.length > 160))
      throw new PluginViewError(`${context}.cancel needs a bounded id and label`);
    return {
      kind,
      value: progress,
      max: value.max == null ? undefined : max,
      label,
      showValue: value.showValue === true,
      ...(action ? { cancel: { id: action.id, label: action.label, run: action.run } } : {}),
    };
  }
  if (kind === "tags") {
    return {
      kind,
      label: string(value.label, `${context}.label`, true),
      values: array(value.values, `${context}.values`, 40).map(
        (tag, index) => string(tag, `${context}.values[${index}]`)!,
      ),
    };
  }
  if (kind === "error") {
    const code = string(value.code, `${context}.code`)!;
    if (code.length > 128 || !/^[a-z0-9][a-z0-9/-]*$/.test(code))
      throw new Error(`${context}.code must be a stable error code`);
    return { kind, code };
  }
  if (kind === "alert") {
    return {
      kind,
      title: string(value.title, `${context}.title`, true),
      message: string(value.message, `${context}.message`)!,
      variant: oneOf(value.variant, ["default", "destructive", "success"] as const, "default", `${context}.variant`),
    };
  }
  if (kind === "divider") return { kind };
  if (kind === "block") {
    const block = string(value.block, `${context}.block`)!;
    // One that is not there now is left out; a name that can never be one is a mistake.
    if (!isAppBlock(block) && !/^[a-z0-9._-]+:[a-z0-9_-]+$/i.test(block))
      throw new PluginViewError(`${context}.block must name a part of the app or a plugin's block`);
    return { kind, block: block as PluginBlockName };
  }
  if (kind === "books") {
    return {
      kind,
      books: array(value.books, `${context}.books`, MAX_LIST_ITEMS).map(
        (id, index) => string(id, `${context}.books[${index}]`)!,
      ),
      layout: oneOf(value.layout, ["grid", "list"] as const, "grid", `${context}.layout`),
      size: oneOf(value.size, ["small", "standard", "large"] as const, "standard", `${context}.size`),
    };
  }
  if (kind === "section" || kind === "group") {
    const blocks = normalizeBlocks(value.blocks, `${context}.blocks`, depth + 1);
    const gap = oneOf(value.gap, ["tight", "normal", "relaxed"] as const, "normal", `${context}.gap`);
    return kind === "section"
      ? {
          kind,
          title: string(value.title, `${context}.title`, true),
          description: string(value.description, `${context}.description`, true),
          blocks,
          gap,
          ...(value.actions == null ? {} : { actions: normalizeActions(value.actions, `${context}.actions`) }),
        }
      : { kind, blocks, gap };
  }
  if (kind === "columns") {
    const cells = array(value.cells, `${context}.cells`, 4);
    if (cells.length < 2) throw new PluginViewError(`${context}.cells needs 2–4 entries`);
    return {
      kind,
      cells: cells.map((cell, index) => normalizeColumnCell(cell, `${context}.cells[${index}]`, depth)),
      gap: oneOf(value.gap, ["tight", "normal", "relaxed"] as const, "normal", `${context}.gap`),
      align: oneOf(value.align, ["start", "center", "baseline", "stretch"] as const, "start", `${context}.align`),
    };
  }
  if (kind === "row") {
    const cells = array(value.cells, `${context}.cells`, 4);
    if (cells.length < 2) throw new PluginViewError(`${context}.cells needs 2–4 entries`);
    return {
      kind,
      cells: cells.map((cell, index) => {
        const entry = record(cell, `${context}.cells[${index}]`);
        const weight =
          entry.weight == null ? undefined : finiteNumber(entry.weight, `${context}.cells[${index}].weight`);
        return {
          weight: weight == null ? undefined : Math.min(4, Math.max(0.25, weight)),
          block: normalizeBlock(entry.block, `${context}.cells[${index}].block`, depth + 1),
        };
      }),
      align: oneOf(value.align, ["start", "center", "baseline"] as const, "start", `${context}.align`),
    };
  }
  if (kind === "list") return normalizeListView(value, context);
  if (kind === "table") return normalizeTableView(value, context);
  if (kind === "tree") return normalizeTreeView(value, context);
  if (kind === "image") return normalizeImageView(value, context);
  if (kind === "drawing") return normalizeDrawing(value, context);
  if (kind === "editor") return normalizeEditorView(value, context);
  if (kind === "form") return normalizeFormView(value, context);
  throw new PluginViewError(`${context}.kind "${kind}" is not supported`);
}

function normalizeDetailView(input: Record<string, unknown>, context: string): PluginDetailView {
  return {
    kind: "detail",
    title: string(input.title, `${context}.title`, true),
    content: normalizeBlocks(input.content, `${context}.content`, 0),
    metadata:
      input.metadata == null
        ? undefined
        : array(input.metadata, `${context}.metadata`, 60).map((item, index) =>
            normalizeMetadataItem(item, `${context}.metadata[${index}]`),
          ),
    controls: input.controls == null ? undefined : normalizeDetailControls(input.controls, `${context}.controls`),
    actions: input.actions == null ? undefined : normalizeActions(input.actions, `${context}.actions`),
  };
}

/** Whether a drawing stands anywhere among `blocks`. */
function holdsDrawing(blocks: readonly PluginBlock[]): boolean {
  return blocks.some((block) => {
    if (block.kind === "drawing") return true;
    if (block.kind === "section" || block.kind === "group") return holdsDrawing(block.blocks);
    if (block.kind === "columns") return block.cells.some((cell) => holdsDrawing(cell.blocks));
    return block.kind === "row" && holdsDrawing(block.cells.map((cell) => cell.block));
  });
}

export const isAppBlock = (name: string): name is AppBlockName => (APP_BLOCKS as readonly string[]).includes(name);

/** Whether the view is one drawing as high as its place: on a page, it is the whole page. */
export function fillsItsPage(view: PluginView): boolean {
  const [only, ...others] = view.kind === "blocks" ? view.blocks : [];
  return only?.kind === "drawing" && only.height === "fill" && others.length === 0;
}

/** Whether the view holds parts of the library page, and so is a page of books like it. */
export function holdsShelfParts(view: PluginView): boolean {
  const holds = (blocks: readonly PluginBlock[]): boolean =>
    blocks.some((block) => {
      if (block.kind === "books") return true;
      if (block.kind === "block") return isAppBlock(block.block);
      if (block.kind === "section" || block.kind === "group") return holds(block.blocks);
      if (block.kind === "columns") return block.cells.some((cell) => holds(cell.blocks));
      return block.kind === "row" && holds(block.cells.map((cell) => cell.block));
    });
  return view.kind === "blocks" && Array.isArray(view.blocks) && holds(view.blocks);
}

/** What may stand where a view is shown. */
export type PluginViewPlace = {
  /** False on a plugin's settings page, which is the app's own all through. */
  drawings?: boolean;
};

export function normalizePluginView(input: unknown, { drawings = true }: PluginViewPlace = {}): PluginView {
  const value = record(input, "view");
  const view = normalizeViewContent(value);
  const blocks = view.kind === "blocks" ? view.blocks : view.kind === "detail" ? view.content : [];
  if (!drawings && holdsDrawing(blocks)) throw new PluginViewError("A drawing cannot stand on a settings page");
  if (value.size != null) {
    view.size = oneOf(value.size, ["compact", "standard", "wide"] as const, "standard", "view.size");
  }
  if (value.fileDrop != null) {
    const drop = record(value.fileDrop, "view.fileDrop");
    if (typeof drop.onDrop !== "function" || (drop.multiple !== undefined && typeof drop.multiple !== "boolean"))
      throw new PluginViewError("Invalid file drop declaration");
    const extensions =
      drop.extensions === undefined
        ? undefined
        : array(drop.extensions, "view.fileDrop.extensions", 32).map((value) => {
            if (typeof value !== "string" || !/^[a-zA-Z0-9]{1,16}$/.test(value))
              throw new PluginViewError("Invalid file drop extension");
            return value.toLowerCase();
          });
    view.fileDrop = {
      multiple: drop.multiple === true,
      extensions,
      onDrop: drop.onDrop as NonNullable<PluginView["fileDrop"]>["onDrop"],
    };
  }
  if (value.onClose !== undefined) {
    if (typeof value.onClose !== "function") throw new PluginViewError("view.onClose must be a function");
    view.onClose = value.onClose as PluginView["onClose"];
  }
  if (value.live == null) return view;
  const live = record(value.live, "view.live");
  if (typeof live.subscribe !== "function") throw new PluginViewError("view.live.subscribe must be a function");
  view.live = { subscribe: live.subscribe as NonNullable<PluginView["live"]>["subscribe"] };
  return view;
}

function normalizeViewContent(input: unknown): PluginView {
  const value = record(input, "view");
  const kind = string(value.kind, "view.kind");
  if (kind === "markdown") {
    return {
      kind,
      title: string(value.title, "view.title", true),
      markdown: string(value.markdown, "view.markdown")!,
    };
  }
  if (kind === "list") return normalizeListView(value, "view");
  if (kind === "table") return normalizeTableView(value, "view");
  if (kind === "tree") return normalizeTreeView(value, "view");
  if (kind === "image") return normalizeImageView(value, "view");
  if (kind === "drawing") throw new PluginViewError("A drawing is a block of a view, not a view of its own");
  if (kind === "editor") return normalizeEditorView(value, "view");
  if (kind === "form") return normalizeFormView(value, "view");
  if (kind === "blocks") {
    return {
      kind,
      title: string(value.title, "view.title", true),
      blocks: normalizeBlocks(value.blocks, "view.blocks", 0),
    };
  }
  if (kind === "detail") return normalizeDetailView(value, "view");
  throw new PluginViewError(`view.kind "${kind}" is not supported`);
}
