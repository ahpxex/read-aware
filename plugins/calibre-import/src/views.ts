/** The import page: what it does, the run's progress, and what came over. */
import type { PluginBlock, PluginContext, PluginView } from "@read-aware/plugin-types";
import type { ImportController } from "./controller";
import type { ImportProblem, ImportState, SkippedFormats } from "./importer";
import { reason, tr } from "./strings";

/** Long lists stop here; the rest is counted. */
const LIST_LIMIT = 30;

type Finished = Extract<ImportState, { phase: "importing" | "done" | "cancelled" | "expired" }>;

function rows(
  locale: string,
  items: Array<{ title: string; value: string }>,
): Extract<PluginBlock, { kind: "keyValue" }> | null {
  if (!items.length) return null;
  const shown = items.slice(0, LIST_LIMIT).map((item) => ({ label: item.title, value: item.value }));
  if (items.length > LIST_LIMIT)
    shown.push({ label: tr(locale, "more", { count: items.length - LIST_LIMIT }), value: "" });
  return { kind: "keyValue", rows: shown, layout: "inline" };
}

const problems = (locale: string, list: ImportProblem[]) =>
  rows(
    locale,
    list.map((item) => ({ title: item.title, value: reason(locale, item.code) })),
  );
const formats = (locale: string, list: SkippedFormats[]) =>
  rows(
    locale,
    list.map((item) => ({ title: item.title, value: item.formats.join(", ") })),
  );

function failureMessage(locale: string, code: string): PluginBlock {
  switch (code) {
    case "calibre/not-a-library":
      return { kind: "alert", variant: "destructive", message: tr(locale, "notLibrary") };
    case "calibre/library-busy":
      return { kind: "alert", variant: "destructive", message: tr(locale, "busy") };
    case "calibre/unreadable-database":
      return { kind: "alert", variant: "destructive", message: tr(locale, "unreadableDatabase") };
    default:
      // Host codes (an expired grant, a refused read) have host-localized copy.
      return { kind: "error", code };
  }
}

function summary(locale: string, state: Finished): PluginBlock[] {
  const blocks: PluginBlock[] = [
    {
      kind: "keyValue",
      layout: "inline",
      rows: [
        { label: tr(locale, "imported"), value: String(state.imported) },
        ...(state.existing ? [{ label: tr(locale, "existing"), value: String(state.existing) }] : []),
        ...(state.previously ? [{ label: tr(locale, "previously"), value: String(state.previously) }] : []),
      ],
    },
    ...(state.existing
      ? [{ kind: "text", variant: "caption", tone: "muted", text: tr(locale, "existingHint") } as PluginBlock]
      : []),
  ];
  const sections: Array<[string, PluginBlock | null, string?]> = [
    [tr(locale, "failedHeading"), problems(locale, state.failed)],
    [tr(locale, "incompleteHeading"), problems(locale, state.incomplete)],
    [tr(locale, "unreadableHeading"), formats(locale, state.unreadable)],
    [tr(locale, "otherFormatsHeading"), formats(locale, state.otherFormats), tr(locale, "otherFormatsHint")],
  ];
  for (const [title, block, description] of sections)
    if (block) blocks.push({ kind: "section", title, ...(description ? { description } : {}), blocks: [block] });
  if (state.customColumns.length)
    blocks.push({
      kind: "text",
      variant: "caption",
      tone: "muted",
      text: tr(locale, "customColumns", { names: state.customColumns.join(", ") }),
    });
  return blocks;
}

/**
 * Whether this device can never grant a folder (a phone or tablet). Asked
 * before rendering so the control is inert there instead of failing on tap.
 * Transient limits and an unknown answer still offer the button: the pick
 * itself reports what went wrong.
 */
async function desktopOnly(ctx: PluginContext): Promise<boolean> {
  try {
    const availability = await ctx.services.session.operationAvailability({ operation: "resources.pickDirectory" });
    return availability.conditions.some(
      (condition) => condition.state === "unavailable" && condition.errorCode === "platform/desktop-only",
    );
  } catch (error) {
    // Without an answer the button stays; choosing a folder surfaces the host's own error.
    console.warn("Calibre import: checking folder access failed", error);
    return false;
  }
}

/**
 * On the settings page the import is one named group among the others, and the
 * lists of a finished import are groups after it. A dialog has its own title.
 */
function onPage(locale: string, blocks: PluginBlock[]): PluginBlock[] {
  return [
    {
      kind: "section",
      title: tr(locale, "importHeading"),
      blocks: blocks.filter((block) => block.kind !== "section"),
    },
    ...blocks.filter((block) => block.kind === "section"),
  ];
}

export async function importView(
  ctx: PluginContext,
  controller: ImportController,
  place: "dialog" | "page" = "dialog",
): Promise<PluginView> {
  const unavailable = await desktopOnly(ctx);
  const choose = (locale: string, label: "choose" | "importAgain") => ({
    id: "choose",
    label: tr(locale, label),
    icon: "folder",
    variant: "solid" as const,
    ...(unavailable ? { disabled: true } : {}),
    run: async () => {
      await controller.start();
      return null;
    },
  });

  const render = (): PluginView => {
    // Read per render: a live update after a language switch speaks the new language.
    const locale = ctx.locale;
    const state = controller.state();
    const blocks: PluginBlock[] = [];
    if (!state || state.phase === "failed") {
      blocks.push(
        { kind: "text", text: tr(locale, "intro") },
        { kind: "text", tone: "muted", text: tr(locale, "promise") },
      );
      if (unavailable) blocks.push({ kind: "alert", message: tr(locale, "desktopOnly") });
      else if (state?.phase === "failed") blocks.push(failureMessage(locale, state.code));
      blocks.push({ kind: "actions", actions: [choose(locale, "choose")] });
    } else if (state.phase === "reading") {
      blocks.push({ kind: "progress", value: null, label: tr(locale, "reading") });
    } else if (state.phase === "importing") {
      blocks.push({
        kind: "progress",
        value: state.handled,
        max: Math.max(1, state.total),
        label: state.current
          ? `${tr(locale, "current", { title: state.current })} · ${tr(locale, "progress", { handled: state.handled, total: state.total })}`
          : tr(locale, "progress", { handled: state.handled, total: state.total }),
        cancel: { id: "stop", label: tr(locale, "stop"), run: () => controller.stop() },
      });
      blocks.push(...summary(locale, state));
    } else {
      if (state.phase === "done") blocks.push({ kind: "heading", text: tr(locale, "done") });
      else
        blocks.push({
          kind: "alert",
          message: tr(locale, state.phase === "expired" ? "expired" : "cancelled"),
        });
      blocks.push(...summary(locale, state));
      if (!controller.running()) blocks.push({ kind: "actions", actions: [choose(locale, "importAgain")] });
    }
    // No title of its own: the dialog and the settings page already name the
    // plugin, and a second heading above the intro only repeated it.
    return { kind: "blocks", blocks: place === "page" ? onPage(locale, blocks) : blocks };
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
            console.warn("Calibre import: updating the page failed", error);
          }
        };
        const unsubscribe = controller.subscribe(() => void publish());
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
