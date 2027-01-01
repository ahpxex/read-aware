/** A column of filters: what the shelf shows is the page's own scope, so the rest of the shelf follows by itself. */

const WORDS = {
  en: {
    status: "Status",
    reading: "Reading",
    unread: "Not started",
    finished: "Finished",
    collections: "Collections",
    authors: "Authors",
    more: "More authors",
    fewer: "Fewer authors",
  },
  zh: {
    status: "阅读状态",
    reading: "在读",
    unread: "未读",
    finished: "读完",
    collections: "收藏集",
    authors: "作者",
    more: "更多作者",
    fewer: "收起",
  },
};

/** As many authors as a glance takes in; the others are one press away. */
const FIRST_AUTHORS = 8;

/** One press filters by a group, another lifts it, and several of a kind go together. */
const choices = (grouping, groups, filter) =>
  groups.map(({ id, label, count }) => {
    const chosen = filter[grouping] ?? [];
    const current = chosen.includes(id);
    return {
      id,
      title: label,
      current,
      accessories: [{ kind: "text", text: String(count) }],
      onSelect: () => ({
        scope: { filter: { [grouping]: current ? chosen.filter((other) => other !== id) : [...chosen, id] } },
      }),
    };
  });

const section = (title, items) => ({ kind: "section", title, blocks: [{ kind: "list", items }] });

const counted = (names) => {
  const counts = new Map();
  for (const name of names) if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  return counts;
};

/** A name as one reads it: without the one in another script behind it. */
const plain = (name) => name.replace(/\s*[（(].*[)）]\s*$/u, "") || name;

export default {
  activate(ctx) {
    const { books, collections } = ctx.domains.library.queries;
    let revision = 0;
    let everyone = false;
    const block = ctx.contributions.blocks.register({
      id: "filters",
      async view({ scope }) {
        const words = WORDS[ctx.locale.startsWith("zh") ? "zh" : "en"];
        const [shelf, kept, reading] = await Promise.all([
          books.list(),
          collections.list(),
          ctx.domains.reading.queries.stats.list(),
        ]);
        if (shelf.length === 0) return null;
        const again = () => block.updateState({ revision: ++revision, visible: true, enabled: true });
        const inside = counted(shelf.map(({ collectionId }) => collectionId));
        const states = new Map(reading.map(({ bookId, status }) => [bookId, status]));
        const status = counted(shelf.map(({ id }) => states.get(id) ?? "unread"));
        const authors = [...counted(shelf.map(({ author }) => author))]
          .sort(([a, many], [b, more]) => more - many || a.localeCompare(b, ctx.locale))
          .map(([name, count]) => ({ id: name, label: plain(name), count }));
        const shown = everyone
          ? authors.slice(0, 300)
          : authors.filter(({ id }, index) => index < FIRST_AUTHORS || scope.filter.author?.includes(id));
        return {
          kind: "blocks",
          blocks: [
            section(
              words.status,
              choices(
                "status",
                ["reading", "unread", "finished"]
                  .filter((id) => status.has(id) || scope.filter.status?.includes(id))
                  .map((id) => ({ id, label: words[id], count: status.get(id) ?? 0 })),
                scope.filter,
              ),
            ),
            ...(kept.length > 0
              ? [
                  section(
                    words.collections,
                    choices(
                      "collection",
                      kept.map(({ id, name }) => ({ id, label: name, count: inside.get(id) ?? 0 })),
                      scope.filter,
                    ),
                  ),
                ]
              : []),
            section(words.authors, [
              ...choices("author", shown, scope.filter),
              ...(authors.length > FIRST_AUTHORS
                ? [
                    {
                      id: "more",
                      title: everyone ? words.fewer : words.more,
                      onSelect: () => {
                        everyone = !everyone;
                        again();
                      },
                    },
                  ]
                : []),
            ]),
          ],
        };
      },
    });
    ctx.domains.library.events.observeInvalidation(() =>
      block.updateState({ revision: ++revision, visible: true, enabled: true }),
    );
  },
};
