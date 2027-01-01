/** A column of filters: what the shelf shows is the page's own scope, so the rest of the shelf follows by itself. */

const STATUS = [
  ["reading", "Reading"],
  ["unread", "Not started"],
  ["finished", "Finished"],
];

/** One press filters by a group, another lifts it, and several of a kind go together. */
const section = (title, grouping, groups, filter) => ({
  kind: "section",
  title,
  gap: "tight",
  blocks: [
    {
      kind: "list",
      items: groups.map(({ id, label, count }) => {
        const chosen = filter[grouping] ?? [];
        const current = chosen.includes(id);
        return {
          id,
          title: label,
          current,
          accessories: count === undefined ? [] : [{ kind: "text", text: String(count) }],
          onSelect: () => ({
            scope: { filter: { [grouping]: current ? chosen.filter((other) => other !== id) : [...chosen, id] } },
          }),
        };
      }),
    },
  ],
});

const counted = (names) => {
  const counts = new Map();
  for (const name of names) if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  return counts;
};

export default {
  activate(ctx) {
    const { books, collections } = ctx.domains.library.queries;
    let revision = 0;
    const block = ctx.contributions.blocks.register({
      id: "filters",
      async view({ scope }) {
        const [shelf, kept] = await Promise.all([books.list(), collections.list()]);
        if (shelf.length === 0) return null;
        const inside = counted(shelf.map(({ collectionId }) => collectionId));
        const authors = [...counted(shelf.map(({ author }) => author))].sort(
          ([a, many], [b, more]) => more - many || a.localeCompare(b),
        );
        return {
          kind: "blocks",
          blocks: [
            section(
              "Status",
              "status",
              STATUS.map(([id, label]) => ({ id, label })),
              scope.filter,
            ),
            ...(kept.length > 0
              ? [
                  section(
                    "Collections",
                    "collection",
                    kept.map(({ id, name }) => ({ id, label: name, count: inside.get(id) ?? 0 })),
                    scope.filter,
                  ),
                ]
              : []),
            section(
              "Authors",
              "author",
              authors.slice(0, 200).map(([name, count]) => ({ id: name, label: name, count })),
              scope.filter,
            ),
          ],
        };
      },
    });
    ctx.domains.library.events.observeInvalidation(() =>
      block.updateState({ revision: ++revision, visible: true, enabled: true }),
    );
  },
};
