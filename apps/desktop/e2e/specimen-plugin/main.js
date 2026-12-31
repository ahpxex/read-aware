/** Shows each kind of view a plugin can declare, and says in a toast what the host handed back. */

const say = (what, value) => ({ toast: `${what}: ${typeof value === "string" ? value : JSON.stringify(value)}` });

const CITIES = [
  { id: "oslo", label: "Oslo", cells: { city: "Oslo", people: 700 } },
  { id: "bergen", label: "Bergen", cells: { city: "Bergen", people: 290 } },
  { id: "tromso", label: "Tromsø", cells: { city: "Tromsø", people: 78 } },
];

function table(sort) {
  const rows = CITIES.map((city) => ({
    ...city,
    onSelect: () => ({ view: { kind: "markdown", title: city.label, markdown: `All about ${city.label}.` } }),
  }));
  if (sort) {
    const way = sort.direction === "ascending" ? 1 : -1;
    rows.sort((a, b) => (a.cells[sort.column] < b.cells[sort.column] ? -way : way));
  }
  return {
    kind: "table",
    title: "Cities",
    columns: [
      { id: "city", label: "City", sortable: true },
      { id: "people", label: "People, thousands", align: "end", sortable: true },
    ],
    rows,
    sort: { value: sort, onChange: (next) => ({ view: table(next) }) },
  };
}

const tree = {
  kind: "tree",
  title: "Animals",
  expandedIds: [],
  nodes: [
    {
      id: "birds",
      title: "Birds",
      children: [
        { id: "owl", title: "Owl", onSelect: () => say("Chosen", "Owl") },
        { id: "wren", title: "Wren", onSelect: () => say("Chosen", "Wren") },
      ],
    },
    { id: "fox", title: "Fox", onSelect: () => say("Chosen", "Fox") },
  ],
};

let saved = { value: "A first line.", revision: "1" };
const editor = () => ({
  kind: "editor",
  title: "Draft",
  label: "Text",
  ...saved,
  maxLength: 40,
  saveLabel: "Keep it",
  onSave: (value, revision) => {
    if (value.includes("bad")) return { fieldErrors: { text: "Not that word." } };
    saved = { value, revision: String(Number(revision) + 1) };
    return say("Kept", value);
  },
});

const page = (number) => ({
  kind: "list",
  title: "Pages",
  items: [{ id: `row-${number}`, title: `Row of page ${number}` }],
  pagination: {
    page: number,
    pageCount: 3,
    ...(number > 1 ? { onPrevious: () => ({ view: page(number - 1) }) } : {}),
    ...(number < 3 ? { onNext: () => ({ view: page(number + 1) }) } : {}),
  },
});

const WORDS = ["alder", "ash", "beech", "birch"];
const search = (query) => ({
  kind: "list",
  title: "Trees",
  items: WORDS.filter((word) => word.startsWith(query)).map((word) => ({
    id: word,
    title: word,
    onSelect: () => say("Found", word),
  })),
  search: { placeholder: "Find a tree", onQuery: (next) => ({ view: search(next) }) },
});

const daysAgo = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
const timeline = () => ({
  kind: "list",
  title: "Diary",
  timeline: true,
  searchable: true,
  searchPlaceholder: "Search the diary",
  items: [
    { id: "now", title: "Wrote a test", timestamp: new Date().toISOString() },
    { id: "long-ago", title: "Bought a boat", keywords: ["sea"], timestamp: daysAgo(400) },
  ],
});

const form = {
  kind: "form",
  title: "Trip",
  submitLabel: "Plan it",
  fields: [
    { kind: "text", id: "where", label: "Where to", maxLength: 20 },
    { kind: "textarea", id: "why", label: "Why" },
    { kind: "number", id: "days", label: "Days", value: 3, min: 1, max: 9 },
    { kind: "date", id: "on", label: "Leaving on", value: "2026-03-05", min: "2026-01-01", max: "2027-12-31" },
    { kind: "time", id: "at", label: "Leaving at", value: "08:30" },
    {
      kind: "select",
      id: "by",
      label: "Travel by",
      value: "train",
      options: [
        { value: "train", label: "Train" },
        { value: "boat", label: "Boat" },
      ],
    },
    {
      kind: "choice",
      id: "class",
      label: "Class",
      value: "second",
      options: [
        { value: "first", label: "First" },
        { value: "second", label: "Second" },
      ],
    },
    {
      kind: "multiChoice",
      id: "pack",
      label: "Take along",
      value: ["book"],
      minSelected: 1,
      options: [
        { value: "book", label: "A book" },
        { value: "coat", label: "A coat" },
      ],
    },
    { kind: "toggle", id: "return", label: "Come back", value: false },
    { kind: "checkbox", id: "friends", label: "Bring friends", value: false },
    { kind: "text", id: "who", label: "Which friends", visibleWhen: { field: "friends", equals: "true" } },
    { kind: "select", id: "hotel", label: "Hotel", value: "", options: [], dynamicOptions: true },
  ],
  resolveOptions: () => [{ value: "grand", label: "The Grand" }],
  onSubmit: (values) =>
    values.where
      ? { view: { kind: "markdown", title: "Planned", markdown: `\`${JSON.stringify(values)}\`` } }
      : { fieldErrors: { where: "Say where." } },
};

const progress = {
  kind: "blocks",
  title: "Work",
  blocks: [
    {
      kind: "progress",
      value: 2,
      max: 8,
      label: "Copying",
      showValue: true,
      cancel: { id: "stop", label: "Stop copying", run: () => say("Stopped", "copying") },
    },
    {
      kind: "actions",
      actions: [
        { id: "ask", label: "Ask first", run: () => ({ view: { ...editor(), title: "Asked" } }) },
        { id: "leave", label: "Leave", run: () => ({ close: true, toast: "Left" }) },
      ],
    },
  ],
};

const SPECIMENS = [
  ["Table", () => table()],
  ["Tree", () => tree],
  ["Editor", editor],
  ["Pages", () => page(1)],
  ["Finder", () => search("")],
  ["Timeline", timeline],
  ["Form", () => form],
  ["Progress", () => progress],
];

export default {
  activate(ctx) {
    const list = (presentation) => ({
      kind: "list",
      title: "Specimens",
      items: SPECIMENS.map(([title, view]) => ({ id: title, title, presentation, onSelect: () => ({ view: view() }) })),
    });
    ctx.contributions.headerActions.register({
      id: "page",
      title: "Specimens",
      icon: "globe",
      surface: "shelf",
      presentation: "page",
      view: () => list("push"),
    });
    ctx.contributions.headerActions.register({
      id: "popup",
      title: "Specimens beside the book",
      icon: "globe",
      surface: "reader",
      view: () => list("dialog"),
    });
    ctx.contributions.sections.register({
      id: "block",
      title: "Specimen block",
      icon: "globe",
      places: ["book", "book-end", "agent"],
      view: ({ place, book }) => ({
        kind: "detail",
        content: [{ kind: "text", text: book ? `${place}: ${book.id ? "a book" : "none"}` : place }],
        actions: [
          {
            id: "more",
            label: "Tell more",
            run: () => ({ view: { kind: "markdown", title: "More", markdown: `More of ${place}.` } }),
          },
        ],
      }),
    });
  },
};
