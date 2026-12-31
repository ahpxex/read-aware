/**
 * Notes in a Folder: one Markdown file per book in a folder the reader hands
 * over, updated while they read. One way, from ReadAware to the folder; what
 * the reader writes in the files stays (region.ts, keeper.ts).
 */
import type { PluginContext, PluginModule } from "@read-aware/plugin-types";
import { codeOf, NotesKeeper } from "./keeper";
import { hostPort } from "./port";
import { localized } from "./strings";
import { notesView } from "./views";

/** Marks come in handfuls; the file is written once the hand rests. */
const SETTLE_MS = 3000;

let stop: (() => void) | null = null;

function start(ctx: PluginContext): () => void {
  const port = hostPort(ctx);
  const keeper = new NotesKeeper(port);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const update = async () => {
    try {
      await keeper.run();
    } catch (error) {
      port.warn("run-failed", codeOf(error));
    }
  };
  const runSoon = (delay = SETTLE_MS) => {
    if (delay === 0) clearTimeout(timer);
    else if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      void update();
    }, delay);
  };

  const view = async () => {
    // What the page opens with is the folder as it is now, not as it was at the last update.
    await keeper.look();
    // Opening the page is also asking why a file is behind: a disk may be back by now.
    runSoon(0);
    return notesView(ctx, keeper, () => runSoon(0));
  };
  ctx.contributions.settingsPage?.register({ view });
  ctx.contributions.commands.register({
    id: "open",
    title: localized("command"),
    icon: "folder",
    keywords: "markdown export notes highlights folder vault 导出 笔记 高亮 文件夹",
    run: async () => ({ view: await view() }),
  });

  const annotations = ctx.domains.annotations!.events;
  for (const event of [
    "highlight.created",
    "highlight.removed",
    "note.created",
    "note.updated",
    "note.removed",
  ] as const)
    annotations.subscribe(event, () => runSoon());
  // Also after a sync or a restore, whatever it brought.
  ctx.domains.conversations?.events.observeInvalidation(() => runSoon());
  for (const event of ["book.metadataEdited", "book.metadataExtracted", "book.merged", "book.restored"] as const)
    ctx.domains.library!.events.subscribe(event, () => runSoon());
  // The reader hands over another folder or takes this one back, here or on another page.
  ctx.services.folders!.observe(() => runSoon());
  // A disk that came back says nothing by itself.
  ctx.services.schedules.bind("update", update);

  return () => {
    clearTimeout(timer);
    keeper.dispose();
  };
}

const plugin: PluginModule = {
  activate(ctx) {
    stop = start(ctx);
  },
  deactivate() {
    stop?.();
    stop = null;
  },
};

export default plugin;
