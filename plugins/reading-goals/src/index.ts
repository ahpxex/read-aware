/**
 * Daily Goal: how much of the reading the reader set out to do each day is
 * done, as a block on the shelf, the Agent's page and the statistics, and in the
 * reader's header and footer.
 */
import type { PluginContext, PluginModule, PluginView } from "@read-aware/plugin-types";
import { dayOf, progress, type Progress } from "./goal";
import { localized, minutesText, streakText, tr } from "./strings";

const GOAL_SETTING = "minutes";
const DEFAULT_GOAL = 30;
/** A sitting is written down in parts: the pages are told once they have settled. */
const SETTLE_MS = 2_000;

function goalOf(ctx: PluginContext): number {
  const set = Number(ctx.services.storage.get<Record<string, unknown>>("settings")?.[GOAL_SETTING]);
  return Number.isFinite(set) && set >= 1 ? Math.round(set) : DEFAULT_GOAL;
}

function block({ minutes, goal, met, streak }: Progress, locale: string): PluginView {
  const days = streak > 1 ? streakText(streak, locale) : null;
  const line = met
    ? [tr(locale, "met"), days]
    : [tr(locale, "left", { time: minutesText(goal - minutes, locale) }), days];
  return {
    kind: "blocks",
    blocks: [
      {
        kind: "group",
        gap: "tight",
        blocks: [
          {
            kind: "progress",
            value: Math.min(minutes, goal),
            max: goal,
            label: met
              ? minutesText(minutes, locale)
              : tr(locale, "done", { minutes: String(minutes), goal: minutesText(goal, locale) }),
          },
          { kind: "text", variant: "caption", tone: "subtle", text: line.filter(Boolean).join(" · ") },
        ],
      },
    ],
  };
}

const plugin: PluginModule = {
  activate(ctx) {
    const today = async () =>
      progress((await ctx.domains.reading!.queries.stats.overview()).daily, goalOf(ctx), dayOf(new Date()));

    const section = ctx.contributions.sections!.register({
      id: "today",
      title: localized("title"),
      icon: "target",
      places: ["shelf", "stats", "agent"],
      view: async () => block(await today(), ctx.locale),
    });
    const status = ctx.contributions.readerStatus!.register({
      id: "today",
      title: localized("title"),
      icon: "target",
      async provide() {
        const { minutes, goal, met } = await today();
        return met
          ? tr(ctx.locale, "met")
          : tr(ctx.locale, "done", { minutes: String(minutes), goal: minutesText(goal, ctx.locale) });
      },
    });

    let revision = 0;
    const tell = async () => {
      const state = { revision: ++revision, visible: true, enabled: true };
      await Promise.all([section.updateState(state), status.updateState(state)]);
    };
    let settling: ReturnType<typeof setTimeout> | undefined;
    ctx.domains.reading!.events.subscribe("book.sessionRecorded", () => {
      clearTimeout(settling);
      settling = setTimeout(() => {
        tell().catch((error: unknown) => console.warn("Daily Goal: the pages could not be told of a sitting", error));
      }, SETTLE_MS);
    });
    ctx.services.storage.onChange(tell);
  },
};

export default plugin;
