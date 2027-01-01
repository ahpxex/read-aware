import { describe, expect, test } from "bun:test";
import {
  holdsShelfParts,
  fillsItsPage,
  navigatePluginViewStack,
  normalizePluginView,
  PluginViewError,
} from "./plugin-view";

const noOp = () => undefined;

describe("normalizePluginView", () => {
  test("file drops freeze bounded filters, preserve the owning callback and reject malformed declarations", () => {
    const extensions = ["EPUB"];
    const view = normalizePluginView({
      kind: "markdown",
      markdown: "x",
      fileDrop: { extensions, onDrop: noOp, hiddenPath: "/private" },
    });
    extensions[0] = "TXT";
    expect(view.fileDrop).toEqual({ multiple: false, extensions: ["epub"], onDrop: noOp });
    for (const fileDrop of [
      [],
      false,
      {},
      { onDrop: "fn" },
      { onDrop: noOp, multiple: 1 },
      { onDrop: noOp, extensions: ["../a"] },
      { onDrop: noOp, extensions: Array(33).fill("txt") },
    ]) {
      expect(() => normalizePluginView({ kind: "markdown", markdown: "x", fileDrop })).toThrow();
    }
  });
  test("progress accepts explicit indeterminate state and bounded cancel actions, never invalid ranges", () => {
    const progress = (block: object) =>
      normalizePluginView({ kind: "blocks", blocks: [{ kind: "progress", ...block }] });
    expect(progress({ value: null, cancel: { id: "job", label: "Cancel", run: noOp } })).toMatchObject({
      blocks: [{ value: null, cancel: { id: "job", run: noOp } }],
    });
    expect(progress({ value: 0, max: 1 })).toMatchObject({ blocks: [{ value: 0, max: 1 }] });
    for (const block of [
      { value: -1 },
      { value: 101 },
      { value: Infinity },
      { value: NaN },
      { value: 1, max: 0 },
      { value: null, max: -1 },
      { value: 1, max: Infinity },
      {},
      { value: null, label: "x".repeat(513) },
      { value: null, cancel: { id: "", label: "Cancel", run: noOp } },
      { value: null, cancel: { id: "job", label: "Cancel", run: "not a callback" } },
    ]) {
      expect(() => progress(block)).toThrow(PluginViewError);
    }
  });
  test("persistent errors accept only stable codes and discard raw messages", () => {
    expect(
      normalizePluginView({ kind: "blocks", blocks: [{ kind: "error", code: "db/locked", message: "PRIVATE" }] }),
    ).toEqual({ kind: "blocks", blocks: [{ kind: "error", code: "db/locked" }] });
    for (const code of ["", "raw error details", "x".repeat(129), "<script>"]) {
      expect(() => normalizePluginView({ kind: "blocks", blocks: [{ kind: "error", code }] })).toThrow();
    }
  });
  test("accepts only a callable live source and discards undeclared source fields", () => {
    const subscribe = () => ({ dispose() {} });
    expect(normalizePluginView({ kind: "markdown", markdown: "Current", live: { subscribe, ignored: noOp } })).toEqual({
      kind: "markdown",
      markdown: "Current",
      live: { subscribe },
    });
    for (const live of [true, [], "source", {}, { subscribe: 1 }]) {
      expect(() => normalizePluginView({ kind: "markdown", markdown: "Current", live })).toThrow(PluginViewError);
    }
  });
  test("accepts a semantic detail with host metadata and actions", () => {
    const view = normalizePluginView({
      kind: "detail",
      content: [{ kind: "text", text: "Primary content", variant: "heading" }],
      metadata: [
        { kind: "label", label: "Book", value: "Frankenstein", icon: "book-open" },
        { kind: "tags", label: "Themes", values: ["chance", "discovery"] },
      ],
      controls: [
        {
          kind: "select",
          id: "language",
          label: "Target language",
          value: "en",
          options: [
            { value: "en", label: "English" },
            { value: "zh-Hans", label: "简体中文" },
          ],
          onChange: noOp,
        },
      ],
      actions: [{ id: "remove", label: "Remove", variant: "ghost", run: noOp }],
    });

    expect(view.kind).toBe("detail");
    if (view.kind !== "detail") throw new Error("unexpected view");
    expect(view.metadata).toHaveLength(2);
    expect(view.controls?.[0].value).toBe("en");
    expect(view.actions?.[0].variant).toBe("ghost");
  });

  test("carries an action's toolbar priority through and rejects unknown values", () => {
    const view = normalizePluginView({
      kind: "list",
      items: [],
      actions: [
        { id: "new", label: "New", priority: "primary", run: noOp },
        { id: "refresh", label: "Refresh", priority: "secondary", run: noOp },
        { id: "export", label: "Export", run: noOp },
      ],
    });
    if (view.kind !== "list") throw new Error("unexpected view");
    expect(view.actions?.map((action) => action.priority)).toEqual(["primary", "secondary", undefined]);
    expect(() =>
      normalizePluginView({
        kind: "list",
        items: [],
        actions: [{ id: "x", label: "X", priority: "tertiary", run: noOp }],
      }),
    ).toThrow(PluginViewError);
  });

  test("rejects a detail control whose value is outside its host-rendered options", () => {
    expect(() =>
      normalizePluginView({
        kind: "detail",
        content: [],
        controls: [
          {
            kind: "select",
            id: "language",
            label: "Target language",
            value: "xx",
            options: [{ value: "en", label: "English" }],
            onChange: noOp,
          },
        ],
      }),
    ).toThrow(/value must match one of its options/);
  });

  test("bounds columns while preserving nested host composition", () => {
    const view = normalizePluginView({
      kind: "blocks",
      blocks: [
        {
          kind: "columns",
          cells: [
            { weight: 99, blocks: [{ kind: "metric", label: "Books", value: "12" }] },
            { weight: 0, blocks: [{ kind: "progress", value: 4, max: 10 }] },
          ],
        },
      ],
    });

    if (view.kind !== "blocks" || view.blocks[0].kind !== "columns") {
      throw new Error("unexpected view");
    }
    expect(view.blocks[0].cells[0].weight).toBe(4);
    expect(view.blocks[0].cells[1].weight).toBe(0.25);
  });

  test("rejects columns outside the 2–4 cell contract", () => {
    expect(() =>
      normalizePluginView({
        kind: "blocks",
        blocks: [{ kind: "columns", cells: [{ blocks: [] }] }],
      }),
    ).toThrow(PluginViewError);
  });

  test("rejects recursively nested layouts beyond the host limit", () => {
    let block: unknown = { kind: "text", text: "leaf" };
    for (let index = 0; index < 8; index += 1) {
      block = { kind: "group", blocks: [block] };
    }

    expect(() => normalizePluginView({ kind: "blocks", blocks: [block] })).toThrow(/6-level limit/);
  });

  test("validates dictionary snapshots before they reach the canonical renderer", () => {
    expect(() =>
      normalizePluginView({
        kind: "blocks",
        blocks: [{ kind: "dictionary", entry: { headword: "serendipity" } }],
      }),
    ).toThrow(/senses must be an array/);
  });

  test("keeps a dictionary entry's gist and rejects one that is not text", () => {
    const view = normalizePluginView({
      kind: "blocks",
      blocks: [{ kind: "dictionary", entry: { headword: "ineffable", gist: "Too great for words.", senses: [] } }],
    });
    expect(view).toMatchObject({ blocks: [{ entry: { gist: "Too great for words.", senses: [] } }] });
    expect(() =>
      normalizePluginView({
        kind: "blocks",
        blocks: [{ kind: "dictionary", entry: { headword: "ineffable", gist: 3, senses: [] } }],
      }),
    ).toThrow(/gist must be a string/);
  });

  test("normalizes searchable lists and their accessories", () => {
    const view = normalizePluginView({
      kind: "list",
      searchable: true,
      timeline: true,
      actions: [{ id: "export", label: "Export saved words", icon: "export", run: noOp }],
      items: [
        {
          id: "one",
          title: "Serendipity",
          timestamp: "2026-07-24T10:00:00.000Z",
          presentation: "dialog",
          keywords: ["chance"],
          thumbnail: { resourceId: "cover-1", alt: "Cover" },
          accessories: [{ kind: "tag", text: "Frankenstein" }],
          onSelect: noOp,
        },
      ],
    });

    expect(view.kind).toBe("list");
    if (view.kind !== "list") throw new Error("unexpected view");
    expect(view.searchable).toBe(true);
    expect(view.timeline).toBe(true);
    expect(view.actions?.[0].id).toBe("export");
    expect(view.items[0].timestamp).toBe("2026-07-24T10:00:00.000Z");
    expect(view.items[0].presentation).toBe("dialog");
    expect(view.items[0].accessories?.[0]).toEqual({ kind: "tag", text: "Frankenstein" });
    expect(view.items[0].thumbnail).toEqual({ resourceId: "cover-1", alt: "Cover" });
    for (const thumbnail of [
      {},
      { resourceId: " ", alt: "Cover" },
      { resourceId: "x".repeat(257), alt: "Cover" },
      { resourceId: "cover-1", alt: 1 },
    ])
      expect(() => normalizePluginView({ kind: "list", items: [{ id: "one", title: "One", thumbnail }] })).toThrow(
        PluginViewError,
      );
  });

  test("preserves change-submit forms for reactive settings", () => {
    const view = normalizePluginView({
      kind: "form",
      submitMode: "change",
      fields: [{ kind: "toggle", id: "enabled", label: "Enabled" }],
      onSubmit: noOp,
    });

    expect(view.kind).toBe("form");
    if (view.kind !== "form") throw new Error("unexpected view");
    expect(view.submitMode).toBe("change");
  });

  test("rejects unknown form submit modes", () => {
    expect(() =>
      normalizePluginView({
        kind: "form",
        submitMode: "later",
        fields: [],
        onSubmit: noOp,
      }),
    ).toThrow(/submitMode must be one of/);
  });

  test("preserves visibleWhen, dynamic selects, and the form's option source", () => {
    const resolveOptions = () => [{ value: "af_bella", label: "af_bella" }];
    const view = normalizePluginView({
      kind: "form",
      fields: [
        {
          kind: "select",
          id: "vendor",
          label: "Provider",
          value: "custom",
          options: [{ value: "custom", label: "Custom" }],
        },
        {
          kind: "select",
          id: "voice",
          label: "Voice",
          dynamicOptions: true,
          helperText: "Listed by the endpoint",
          visibleWhen: { field: "vendor", equals: "custom" },
        },
        {
          kind: "text",
          id: "endpoint",
          label: "Endpoint",
          visibleWhen: { field: "vendor", equals: ["custom", "local"] },
        },
      ],
      onSubmit: noOp,
      resolveOptions,
    });

    expect(view.kind).toBe("form");
    if (view.kind !== "form") throw new Error("unexpected view");
    expect(view.resolveOptions).toBe(resolveOptions);
    const voice = view.fields[1];
    if (voice.kind !== "select") throw new Error("unexpected field");
    // A dynamic select may omit the static options list entirely.
    expect(voice.dynamicOptions).toBe(true);
    expect(voice.options).toEqual([]);
    expect(voice.helperText).toBe("Listed by the endpoint");
    expect(voice.visibleWhen).toEqual({ field: "vendor", equals: "custom" });
    expect(view.fields[2].visibleWhen).toEqual({
      field: "vendor",
      equals: ["custom", "local"],
    });
  });

  test("normalizes bounded plain-text editors and preserves opaque callback revisions", async () => {
    const onSave = async (_value: string, _revision: string) => ({ toast: "Saved" });
    const onCancel = () => ({ close: true });
    const view = normalizePluginView({
      kind: "blocks",
      blocks: [
        {
          kind: "editor",
          label: "Note text",
          value: "Draft",
          revision: "opaque:r1",
          maxLength: 100_000,
          onSave,
          onCancel,
        },
      ],
    });
    if (view.kind !== "blocks" || view.blocks[0].kind !== "editor") throw new Error("unexpected editor view");
    expect(view.blocks[0]).toMatchObject({ kind: "editor", value: "Draft", revision: "opaque:r1", maxLength: 100_000 });
    expect(view.blocks[0].onSave).toBe(onSave);
    expect(view.blocks[0].onCancel).toBe(onCancel);
    expect(await view.blocks[0].onSave("Saved", view.blocks[0].revision)).toEqual({ toast: "Saved" });
    expect(await view.blocks[0].onCancel!()).toEqual({ close: true });
    for (const editor of [
      { label: "Note", value: "", revision: "", maxLength: 1, onSave },
      { label: "Note", value: "", revision: "r1", maxLength: 0, onSave },
      { label: "Note", value: "", revision: "r1", maxLength: 100_001, onSave },
      { label: "Note", value: "x", revision: "r1", maxLength: 1.5, onSave },
      { label: "Note", value: "xx", revision: "r1", maxLength: 1, onSave },
      { label: "Note", value: "", revision: "r1", maxLength: 1, onSave: "not a callback" },
      { label: "Note", value: "", revision: "r1", maxLength: 1, onSave, onCancel: "not a callback" },
    ]) {
      expect(() => normalizePluginView({ kind: "editor", ...editor })).toThrow(PluginViewError);
    }
  });

  test("a dynamic select can declare its list to be the whole set", () => {
    const view = normalizePluginView({
      kind: "form",
      fields: [
        { kind: "select", id: "catalog", label: "Voice", options: [], dynamicOptions: true },
        {
          kind: "select",
          id: "closed",
          label: "Theme",
          options: [],
          dynamicOptions: true,
          allowManualEntry: false,
        },
      ],
      onSubmit: () => ({}),
    });
    const fields = (view as { fields: Record<string, unknown>[] }).fields;
    // Catalogs stay open by default — the escape hatch is opt-OUT.
    expect(fields[0].allowManualEntry).toBeUndefined();
    expect(fields[1].allowManualEntry).toBe(false);
  });

  test("normalizes time fields and drops a value that is not a time", () => {
    const view = normalizePluginView({
      kind: "form",
      fields: [
        { kind: "time", id: "start", label: "Starts at", value: "07:00", minuteStep: 15 },
        { kind: "time", id: "end", label: "Ends at", value: "7pm" },
        { kind: "time", id: "wrap", label: "Wraps at", value: "24:00" },
      ],
      onSubmit: () => ({}),
    });
    const fields = (view as { fields: Record<string, unknown>[] }).fields;
    expect(fields[0]).toMatchObject({ kind: "time", value: "07:00", minuteStep: 15 });
    // A junk time renders as unset rather than failing the whole view.
    expect(fields[1].value).toBeUndefined();
    expect(fields[2].value).toBeUndefined();
  });

  test("rejects malformed visibleWhen conditions and non-dynamic selects without options", () => {
    expect(() =>
      normalizePluginView({
        kind: "form",
        fields: [{ kind: "text", id: "a", label: "A", visibleWhen: { field: "b", equals: [] } }],
        onSubmit: noOp,
      }),
    ).toThrow(/equals/);
    expect(() =>
      normalizePluginView({
        kind: "form",
        fields: [{ kind: "select", id: "a", label: "A" }],
        onSubmit: noOp,
      }),
    ).toThrow(/options/);
  });
});

describe("navigatePluginViewStack", () => {
  const root = normalizePluginView({ kind: "blocks", blocks: [] });
  const detail = normalizePluginView({ kind: "blocks", blocks: [{ kind: "text", text: "A" }] });
  const refreshedRoot = normalizePluginView({ kind: "blocks", blocks: [{ kind: "text", text: "B" }] });

  test("pushes, replaces, and resets host view stacks", () => {
    expect(navigatePluginViewStack([root], detail, "push")).toEqual([root, detail]);
    expect(navigatePluginViewStack([root, detail], refreshedRoot, "replace")).toEqual([root, refreshedRoot]);
    expect(navigatePluginViewStack([root, detail], refreshedRoot, "reset")).toEqual([refreshedRoot]);
  });

  test("rejects unknown navigation modes", () => {
    expect(() => navigatePluginViewStack([root], detail, "teleport")).toThrow(/unknown plugin navigation mode/);
  });
});

describe("plugin-computed list search (views 1.12)", () => {
  test("keeps the query callback, rejects malformed declarations and the local-filter combination", () => {
    const onQuery = () => null;
    const view = normalizePluginView({
      kind: "list",
      items: [],
      search: { placeholder: "Go to", autoFocus: true, onQuery, extra: 1 },
    });
    expect(view).toMatchObject({ kind: "list", search: { placeholder: "Go to", autoFocus: true, onQuery } });
    expect(normalizePluginView({ kind: "list", items: [], search: { onQuery } })).toMatchObject({
      search: { onQuery, placeholder: undefined, autoFocus: undefined },
    });
    for (const search of [
      true,
      [],
      {},
      { onQuery: "fn" },
      { onQuery, autoFocus: "yes" },
      { onQuery, placeholder: 3 },
    ]) {
      expect(() => normalizePluginView({ kind: "list", items: [], search })).toThrow(PluginViewError);
    }
    expect(() => normalizePluginView({ kind: "list", items: [], searchable: true, search: { onQuery } })).toThrow(
      /cannot be combined/,
    );
  });
  test("actions carry an explicit disabled flag and reject other shapes", () => {
    const run = () => null;
    const view = normalizePluginView({
      kind: "list",
      items: [],
      actions: [
        { id: "back", label: "Back", disabled: true, run },
        { id: "forward", label: "Forward", run },
      ],
    });
    expect(view).toMatchObject({
      actions: [
        { id: "back", disabled: true },
        { id: "forward", disabled: undefined },
      ],
    });
    expect(() =>
      normalizePluginView({ kind: "list", items: [], actions: [{ id: "back", label: "Back", disabled: "no", run }] }),
    ).toThrow(PluginViewError);
  });
});

describe("container size and section actions (views 1.13)", () => {
  test("a view may declare the width its container opens at; other values reject", () => {
    for (const size of ["compact", "standard", "wide"] as const) {
      expect(normalizePluginView({ kind: "markdown", markdown: "x", size }).size).toBe(size);
    }
    expect(normalizePluginView({ kind: "markdown", markdown: "x" }).size).toBeUndefined();
    for (const size of ["huge", 3, true]) {
      expect(() => normalizePluginView({ kind: "markdown", markdown: "x", size })).toThrow(PluginViewError);
    }
  });
  test("a section carries its own actions, with or without a title", () => {
    const run = () => null;
    const titled = normalizePluginView({
      kind: "blocks",
      blocks: [{ kind: "section", title: "Themes", blocks: [], actions: [{ id: "new", label: "New theme", run }] }],
    });
    expect(titled).toMatchObject({ blocks: [{ kind: "section", actions: [{ id: "new", label: "New theme", run }] }] });
    const untitled = normalizePluginView({
      kind: "blocks",
      blocks: [{ kind: "section", blocks: [], actions: [{ id: "new", label: "New", run }] }],
    });
    expect(untitled).toMatchObject({ blocks: [{ kind: "section", actions: [{ id: "new" }] }] });
    const plain = normalizePluginView({ kind: "blocks", blocks: [{ kind: "section", blocks: [] }] });
    expect(plain).toMatchObject({ blocks: [{ kind: "section" }] });
    expect((plain as { blocks: Array<{ actions?: unknown }> }).blocks[0]!.actions).toBeUndefined();
    for (const actions of [{}, [{ id: "new", label: "New", run: "fn" }]]) {
      expect(() => normalizePluginView({ kind: "blocks", blocks: [{ kind: "section", blocks: [], actions }] })).toThrow(
        PluginViewError,
      );
    }
  });
});

describe("date, multiChoice and maxLength form fields (views 1.15)", () => {
  const formFields = (fields: unknown[]) =>
    (normalizePluginView({ kind: "form", fields, onSubmit: () => ({}) }) as { fields: Record<string, unknown>[] })
      .fields;
  const rejects = (field: Record<string, unknown>, message: RegExp) =>
    expect(() => normalizePluginView({ kind: "form", fields: [field], onSubmit: () => ({}) })).toThrow(message);

  test("a date keeps a real YYYY-MM-DD value and its bounds, and drops a junk value", () => {
    const fields = formFields([
      { kind: "date", id: "on", label: "On", value: "2027-03-14", min: "2027-01-01", max: "2027-12-31" },
      { kind: "date", id: "feb", label: "Feb", value: "2027-02-29" },
      { kind: "date", id: "us", label: "US", value: "03/14/2027" },
      // Outside its bounds but real: kept, so the user sees it and the submit reports the range.
      { kind: "date", id: "past", label: "Past", value: "2026-12-01", min: "2027-01-01" },
    ]);
    expect(fields[0]).toEqual({
      kind: "date",
      id: "on",
      label: "On",
      value: "2027-03-14",
      min: "2027-01-01",
      max: "2027-12-31",
      helperText: undefined,
    });
    expect(fields[1].value).toBeUndefined();
    expect(fields[2].value).toBeUndefined();
    expect(fields[3].value).toBe("2026-12-01");
  });

  test("date bounds must be real dates in order", () => {
    rejects({ kind: "date", id: "d", label: "D", min: "2027-02-30" }, /min must be a YYYY-MM-DD date/);
    rejects({ kind: "date", id: "d", label: "D", max: 20271231 }, /max must be a YYYY-MM-DD date/);
    rejects({ kind: "date", id: "d", label: "D", min: "2027-06-01", max: "2027-05-31" }, /min must not be later/);
  });

  test("a multiChoice selection keeps option order, each value once, and drops unknown values", () => {
    const [field] = formFields([
      {
        kind: "multiChoice",
        id: "days",
        label: "Days",
        value: ["fri", "mon", "sun", "fri", "someday"],
        options: [
          { value: "mon", label: "Mon" },
          { value: "wed", label: { default: "Wed", translations: { de: "Mi" } } },
          { value: "fri", label: "Fri" },
          { value: "sun", label: "Sun" },
        ],
        minSelected: 1,
        helperText: "Pick the days it rings.",
      },
    ]);
    expect(field).toMatchObject({
      kind: "multiChoice",
      value: ["mon", "fri", "sun"],
      minSelected: 1,
      helperText: "Pick the days it rings.",
    });
    expect((field.options as unknown[])[1]).toEqual({
      value: "wed",
      label: { default: "Wed", translations: { de: "Mi" } },
    });
    // No declared selection stays undefined; the draft starts it empty.
    expect(formFields([{ kind: "multiChoice", id: "m", label: "M", options: [] }])[0].value).toBeUndefined();
  });

  test("a multiChoice declaration rejects duplicate options, a non-list value and an impossible minimum", () => {
    const options = [
      { value: "a", label: "A" },
      { value: "b", label: "B" },
    ];
    rejects(
      { kind: "multiChoice", id: "m", label: "M", options: [...options, { value: "a", label: "A again" }] },
      /unique/,
    );
    rejects({ kind: "multiChoice", id: "m", label: "M", options, value: "a" }, /value must be an array/);
    rejects({ kind: "multiChoice", id: "m", label: "M", options, value: ["a", 1] }, /value\[1\] must be a string/);
    for (const minSelected of [-1, 1.5, 3, "1"]) {
      rejects({ kind: "multiChoice", id: "m", label: "M", options, minSelected }, /minSelected/);
    }
    expect(formFields([{ kind: "multiChoice", id: "m", label: "M", options, minSelected: 2 }])[0].minSelected).toBe(2);
  });

  test("text and textarea carry a positive integer maxLength, and a longer declared value is kept for the submit to report", () => {
    const fields = formFields([
      { kind: "text", id: "title", label: "Title", value: "Read", maxLength: 80 },
      { kind: "textarea", id: "note", label: "Note", value: "Too long", maxLength: 3 },
      { kind: "text", id: "free", label: "Free" },
    ]);
    expect(fields[0].maxLength).toBe(80);
    expect(fields[1]).toMatchObject({ maxLength: 3, value: "Too long" });
    expect("maxLength" in fields[2]).toBe(false);
    for (const maxLength of [0, -5, 2.5, Number.POSITIVE_INFINITY, "80"]) {
      rejects({ kind: "text", id: "t", label: "T", maxLength }, /maxLength/);
      rejects({ kind: "textarea", id: "t", label: "T", maxLength }, /maxLength/);
    }
  });
});

describe("parallel text (views 1.16)", () => {
  const view = (block: Record<string, unknown>) =>
    normalizePluginView({ kind: "blocks", blocks: [{ kind: "parallelText", ...block }] } as never);
  test("keeps pairs, a missing counterpart and the way to pick words", () => {
    const onPick = () => null;
    expect(
      view({
        parts: [{ source: "a", target: "b" }, { source: "c" }],
        pending: true,
        pick: { label: "Look up", onPick },
      }),
    ).toEqual({
      kind: "blocks",
      title: undefined,
      blocks: [
        {
          kind: "parallelText",
          parts: [{ source: "a", target: "b" }, { source: "c" }],
          pending: true,
          pick: { label: "Look up", onPick },
        },
      ],
    });
  });
  test("rejects parts that are not text, too many of them, and a pick without a handler", () => {
    expect(() => view({ parts: [{ target: "b" }] })).toThrow("source must be a string");
    expect(() => view({ parts: Array.from({ length: 1001 }, () => ({ source: "a" })) })).toThrow("1000-item limit");
    expect(() => view({ parts: [], pick: { label: "Look up" } })).toThrow("onPick must be a function");
  });
});

describe("the app's parts, blocks and books in a view (views 1.18)", () => {
  const first = (block: unknown) => {
    const view = normalizePluginView({ kind: "blocks", blocks: [block] } as never);
    return view.kind === "blocks" ? view.blocks[0] : undefined;
  };
  test("a part of the app, a plugin's block and books are told by their names", () => {
    expect(first({ kind: "block", block: "shelf.wall", secret: 1 })).toEqual({ kind: "block", block: "shelf.wall" });
    // Whether it is there is not known here: one that is not is left out.
    expect(first({ kind: "block", block: "reading-goals:today" })).toEqual({
      kind: "block",
      block: "reading-goals:today",
    });
    expect(first({ kind: "books", books: ["a", "b"] })).toEqual({
      kind: "books",
      books: ["a", "b"],
      layout: "grid",
      size: "standard",
    });
    expect(first({ kind: "books", books: [], size: "large" })).toMatchObject({ size: "large" });
    for (const wrong of ["shelf.floor", "", "a:b:c", 3]) expect(() => first({ kind: "block", block: wrong })).toThrow();
    for (const wrong of [undefined, "a", [1]]) expect(() => first({ kind: "books", books: wrong })).toThrow();
    expect(() => first({ kind: "books", books: [], layout: "wall" })).toThrow();
    expect(() => first({ kind: "books", books: [], size: "huge" })).toThrow();
  });
  test("a page is one drawing's when that is as high as its place and alone in it", () => {
    const fills = (...blocks: unknown[]) => fillsItsPage({ kind: "blocks", blocks } as never);
    const drawing = { kind: "drawing", page: "pages/map.html", title: "Map", height: "fill" };
    expect(fills(drawing)).toBe(true);
    expect(fills({ ...drawing, height: 400 })).toBe(false);
    expect(fills({ ...drawing, height: undefined })).toBe(false);
    expect(fills({ kind: "text", text: "Above" }, drawing)).toBe(false);
    expect(fills()).toBe(false);
    expect(fillsItsPage({ kind: "message", title: "M", message: "m" } as never)).toBe(false);
  });
  test("a list says how close its rows stand, or leaves it to the app", () => {
    const density = (value?: unknown) => {
      const view = normalizePluginView({ kind: "list", items: [], density: value } as never);
      return view.kind === "list" && view.density;
    };
    expect(density("compact")).toBe("compact");
    expect(density()).toBeUndefined();
    expect(() => density("tight")).toThrow();
  });
  test("a page is the shelf's when it holds the shelf's parts or books, however deep", () => {
    const holds = (...blocks: unknown[]) => holdsShelfParts({ kind: "blocks", blocks } as never);
    const wall = { kind: "block", block: "shelf.wall" };
    expect(holds(wall)).toBe(true);
    expect(holds({ kind: "columns", cells: [{ blocks: [{ kind: "section", title: "S", blocks: [wall] }] }] })).toBe(
      true,
    );
    expect(holds({ kind: "group", blocks: [{ kind: "books", books: [] }] })).toBe(true);
    expect(holds({ kind: "block", block: "another:block" }, { kind: "text", text: "shelf.wall" })).toBe(false);
  });
  test("a list says which of its items it is at", () => {
    const list = normalizePluginView({
      kind: "list",
      items: [
        { id: "a", title: "A", current: true },
        { id: "b", title: "B", current: "yes" },
      ],
    } as never);
    expect(list.kind === "list" && list.items.map(({ current }) => current)).toEqual([true, undefined]);
  });
});
