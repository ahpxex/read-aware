/** The plugin's page: choosing the folder, what is in it, and files the reader changed. */
import type { PluginAction, PluginBlock, PluginContext, PluginView } from "@read-aware/plugin-types";
import type { NotesKeeper } from "./keeper";
import { tr } from "./strings";

/** Long lists stop here; the rest is counted. */
const LIST_LIMIT = 30;

const caption = (text: string): PluginBlock => ({ kind: "text", tone: "muted", text });

function moment(locale: string, at: number): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(at);
}

export function notesView(ctx: PluginContext, keeper: NotesKeeper, runSoon: () => void): PluginView {
  const choose = (locale: string, first: boolean): PluginAction => ({
    id: "choose",
    label: tr(locale, first ? "choose" : "change"),
    icon: "folder",
    variant: first ? "solid" : "outline",
    run: async () => {
      if (!(await keeper.choose()).cancelled) runSoon();
      return null;
    },
  });

  const render = (): PluginView => {
    // Read per render: a live update after a language switch speaks the new language.
    const locale = ctx.locale;
    const { folder, running, books, edited, writtenAt, looked, problem } = keeper.state();
    if (!folder)
      return {
        kind: "blocks",
        blocks: [
          {
            kind: "section",
            title: tr(locale, "group"),
            blocks: [
              { kind: "text", text: tr(locale, "anyFolder") },
              { kind: "actions", actions: [choose(locale, true)] },
            ],
          },
        ],
      };
    const reachable = folder.state === "available";
    // Nothing is said of the notes until they were looked through.
    const empty = books === 0 && !running && !problem && reachable;
    const blocks: PluginBlock[] = empty
      ? looked
        ? [{ kind: "text", text: tr(locale, "none") }]
        : []
      : [
          {
            kind: "keyValue",
            layout: "inline",
            rows: [
              { label: tr(locale, "books"), value: new Intl.NumberFormat(locale).format(books) },
              ...(writtenAt === null ? [] : [{ label: tr(locale, "lastWritten"), value: moment(locale, writtenAt) }]),
            ],
          },
        ];
    if (!reachable) blocks.push({ kind: "alert", message: tr(locale, "waiting") });
    else if (running)
      blocks.push({ kind: "progress", value: running.done, max: running.total, label: tr(locale, "writing") });
    else if (problem) blocks.push({ kind: "error", code: problem });
    if (!empty) blocks.push(caption(tr(locale, "yours")));
    blocks.push({ kind: "actions", actions: [choose(locale, false)] });
    const groups: PluginBlock[] = [{ kind: "section", title: tr(locale, "group"), blocks }];
    if (edited.length > 0) {
      const names = edited.slice(0, LIST_LIMIT).map((path) => ({ label: path.replace(/\.md$/i, ""), value: "" }));
      if (edited.length > LIST_LIMIT)
        names.push({ label: tr(locale, "more", { count: edited.length - LIST_LIMIT }), value: "" });
      groups.push({
        kind: "section",
        title: tr(locale, "editedTitle"),
        description: tr(locale, "editedHint"),
        blocks: [
          { kind: "keyValue", layout: "inline", rows: names },
          {
            kind: "actions",
            actions: [
              {
                id: "write-anew",
                label: tr(locale, "writeAnew"),
                variant: "outline",
                ...(reachable ? {} : { disabled: true }),
                run: async () => {
                  await keeper.writeAnew();
                  return null;
                },
              },
            ],
          },
        ],
      });
    }
    return { kind: "blocks", blocks: groups };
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
            console.warn("Notes in a Folder: updating the page failed", error);
          }
        };
        const unsubscribe = keeper.subscribe(() => void publish());
        // Each subscription starts with the current snapshot.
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
