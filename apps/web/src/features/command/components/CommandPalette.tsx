import { useEffect, useMemo, useState } from "react";
import { Check } from "@phosphor-icons/react";
import { Palette, PaletteGroup, PaletteOption, Spinner } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { buildCommands, type CommandContext, type CommandItem, type OwnCommandGroup } from "../lib/build-commands";
import { filterCommands } from "../lib/filter-commands";
import { availableCommandIndex, nextCommandIndex } from "../lib/command-selection";
import { useAtom } from "jotai";
import { isMobileOS } from "@/platform/environment";
import { commandQueryAtom } from "@/state/ui";
import { WorkspaceCommit } from "@/components/WorkspaceCommit";
import { useCommandExecution, type NativeCommandExecutor } from "../hooks/useCommandExecution";
import { useLibrarySearchCommands } from "../hooks/useLibrarySearchCommands";
import { useNoteSearchCommands } from "../hooks/useNoteSearchCommands";
import { usePluginSearchCommands } from "../hooks/usePluginSearchCommands";
import { useReadingAiCommands } from "../hooks/useReadingAiCommands";
import { useReadingHistoryCommands } from "../hooks/useReadingHistoryCommands";
import { useSettingsCommands } from "../hooks/useSettingsCommands";

type CommandPaletteProps = {
  isOpen: boolean;
  onClose: () => void;
  ctx: CommandContext;
  /** Externally contributed items (e.g. plugin actions), appended to the set. */
  extraItems?: CommandItem[];
  workspaceToken?: number;
  executeHost?: NativeCommandExecutor;
};

/**
 * Command center (⌘K): one search box over everything: the books and what they
 * say, notes, bookmarks and conversations, what plugins keep, the commands and
 * the settings. The available commands are built dynamically from the current
 * context, ranked by query relevance, and grouped into sections. On a phone,
 * what is in the library comes first.
 */
export function CommandPalette({
  isOpen,
  onClose,
  ctx,
  extraItems,
  workspaceToken = 0,
  executeHost,
}: CommandPaletteProps) {
  const { t } = useTranslation("command");
  const [query, setQuery] = useAtom(commandQueryAtom);
  // The highlighted command, by id and for the query it was chosen under: a
  // list that changes under it (the library updating) keeps it highlighted,
  // and a new query starts from its best match.
  const [highlight, setHighlight] = useState<{ query: string; id: string } | null>(null);
  const { run, dismiss, busy } = useCommandExecution(isOpen, onClose, executeHost);
  const readingAiCommands = useReadingAiCommands(isOpen);
  const readingHistoryCommands = useReadingHistoryCommands(isOpen);

  // A phone has no command key: its search is opened to find something to read.
  const contentFirst = isMobileOS();
  const settings = useSettingsCommands();
  const notes = useNoteSearchCommands(isOpen, query, ctx.books);
  const library = useLibrarySearchCommands(isOpen, query, ctx.books);
  const found = usePluginSearchCommands(isOpen, query);
  const pending = notes.pending || library.pending || found.pending;
  const failure = notes.failure ?? library.failure ?? found.failure;
  const searchLabel = t("search.placeholder");

  const items = useMemo(
    () =>
      isOpen
        ? [
            ...buildCommands(ctx, t),
            ...readingHistoryCommands,
            ...readingAiCommands,
            ...(extraItems ?? []),
            ...settings,
          ]
        : [],
    // Rebuild when the underlying data changes (actions are stable setters) or
    // the language switches (labels/keywords are translated).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      isOpen,
      ctx.activeTopNav,
      ctx.destinations,
      ctx.readingBookId,
      ctx.shelfView,
      ctx.collections,
      ctx.books,
      ctx.importBook,
      extraItems,
      readingHistoryCommands,
      readingAiCommands,
      settings,
      t,
    ],
  );
  const groups = useMemo(
    () => filterCommands([...items, ...notes.items, ...library.items, ...found.items], query, { contentFirst }),
    [items, notes.items, library.items, found.items, query, contentFirst],
  );
  const flat = useMemo(() => groups.flatMap((group) => group.items), [groups]);

  useEffect(() => {
    if (isOpen) setHighlight(null);
  }, [isOpen]);

  const chosen = highlight?.query === query ? flat.findIndex((item) => item.id === highlight.id) : -1;
  const selectedIndex = availableCommandIndex(flat, Math.max(chosen, 0));
  const highlightAt = (index: number) => {
    const item = flat[index];
    if (item) setHighlight({ query, id: item.id });
  };

  let runningIndex = -1;

  return (
    <>
      {isOpen && <WorkspaceCommit surface="search" token={workspaceToken} />}
      <Palette
        open={isOpen}
        onClose={dismiss}
        searchLabel={searchLabel}
        query={query}
        onQueryChange={setQuery}
        selectedIndex={selectedIndex}
        onMove={(direction) => highlightAt(nextCommandIndex(flat, selectedIndex, direction))}
        onRun={() => {
          const item = flat[selectedIndex];
          if (item) void run(item);
        }}
        busy={busy}
        footer={
          <>
            {failure && flat.length > 0 ? (
              <span role="alert">{failure.body}</span>
            ) : (
              <span>{t("results", { count: flat.length })}</span>
            )}
            {/* The keyboard's ways: a phone has none of these keys. */}
            {!isMobileOS() && (
              <div className="flex gap-3">
                <span>{t("footer.navigate")}</span>
                <span>{t("footer.run")}</span>
                <span>{t("footer.close")}</span>
              </div>
            )}
          </>
        }
        status={
          flat.length === 0 ? (
            <div className="px-4 py-12 text-center text-sm text-fg-muted">
              {/* A search that is still going may have it: "no matches" waits for it, and is not said for a
                  failed read. */}
              {failure ? (
                <p role="alert">{failure.body}</p>
              ) : pending ? (
                <Spinner size="sm" label={searchLabel} className="mx-auto" />
              ) : (
                t("noMatches", { query })
              )}
            </div>
          ) : undefined
        }
      >
        {groups.map((group) => (
          <PaletteGroup
            key={group.group}
            label={group.items[0]?.groupLabel ?? t(`groups.${group.group as OwnCommandGroup}`)}
          >
            {group.items.map((item) => {
              runningIndex += 1;
              const index = runningIndex;
              return (
                <PaletteOption
                  key={item.id}
                  index={index}
                  selected={index === selectedIndex}
                  disabled={item.disabled || busy}
                  aria-checked={item.checked}
                  onHover={() => highlightAt(index)}
                  onRun={() => {
                    void run(item);
                  }}
                >
                  <span className="flex h-9 w-7 shrink-0 items-center justify-center overflow-hidden rounded-mark">
                    {item.kind === "book" && item.coverUrl ? (
                      <img src={item.coverUrl} alt="" className="h-full w-full object-cover" />
                    ) : (
                      <span className="flex h-7 w-7 items-center justify-center text-fg-muted">{item.icon}</span>
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-fg">{item.title}</span>
                    {/* A plugin's one command is often named after it. */}
                    {item.subtitle && item.subtitle !== item.title && (
                      <span className="block truncate text-caption text-fg-muted">{item.subtitle}</span>
                    )}
                  </span>
                  {item.checked && <Check size={16} aria-hidden="true" className="shrink-0" />}
                </PaletteOption>
              );
            })}
          </PaletteGroup>
        ))}
      </Palette>
    </>
  );
}
