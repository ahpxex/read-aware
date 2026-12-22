import {
  ChatCircleDots,
  Check,
  Copy,
  Highlighter,
  NotePencil,
  TextUnderline,
  type Icon as PhosphorIcon,
} from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { useAtomValue } from "jotai";
import { IconButton, Tooltip } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "@/i18n";
import {
  CORE_MENU_ITEMS,
  CORE_OVERFLOW_DEFAULTS,
  coreMenuMeta,
  menuConfigAtom,
  MenuOverflow,
  pluginMenuId,
  resolveSurfaceLayout,
  type MenuOverflowEntry,
} from "@/features/menus";
import {
  contributionText,
  renderPluginIcon,
  runPluginContribution,
  selectionActionsAtom,
  type SelectionActionInput,
} from "@/features/plugins";
import { useAnchoredMenuPosition } from "../hooks/useAnchoredMenuPosition";
import { useCopiedFeedback, type CopyAction } from "../hooks/useCopiedFeedback";
import { useSystemTextMenuItems } from "../hooks/useSystemTextMenuItems";
import type { SelectionOverlayRect } from "../lib/selection-text";
import type { SystemTextHandlers } from "../lib/system-text-handlers";
import { FloatingBar, MenuDivider, menuActionClass } from "./menu-chrome";

/** Asking about the words: in a book "Ask AI about this", in a chat the reply to them. */
export type SelectionMenuAsk = {
  run: () => void;
  /** Named for the surface; "Ask AI about this" by default. */
  label?: string;
  Icon?: PhosphorIcon;
};

export type SelectionMenuProps = {
  /** Where the words are, in the overlay's coordinates; null shows nothing. */
  anchorRect: SelectionOverlayRect | null;
  /** Names the words acted on, so "Copied" never carries over to others. */
  passageKey: string;
  onCopy: CopyAction;
  /** One-click highlight (default color) — applied immediately, no extra step. */
  onHighlight?: () => void;
  onUnderline?: () => void;
  onAddNote?: () => void;
  ask?: SelectionMenuAsk;
  /** New marks and notes wait: their actions stay in place, disabled, and their tooltips say this. */
  marksPausedReason?: string;
  /** Selection context for plugin-contributed actions (null hides them). */
  pluginInput?: SelectionActionInput | null;
  /** The operating system's text services for this passage (null hides them). */
  systemText?: SystemTextHandlers | null;
  /** The surface's own entries, after the arranged ones behind "more". */
  extraEntries?: readonly MenuOverflowEntry[];
};

/** The actions that write a mark or a note, which wait while marks are paused. */
const MARK_ACTIONS = new Set(["core:highlight", "core:underline", "core:addNote"]);
const NO_ENTRIES: readonly MenuOverflowEntry[] = [];

/**
 * The action bar over selected words, in a book and in a chat — item set,
 * order, and overflow are user-arranged (settings → Menus), core and plugin
 * actions interleaved alike. A surface offers the actions it passes handlers
 * for.
 */
export function SelectionMenu({
  anchorRect,
  passageKey,
  onCopy,
  onHighlight,
  onUnderline,
  onAddNote,
  ask,
  marksPausedReason,
  pluginInput = null,
  systemText = null,
  extraEntries = NO_ENTRIES,
}: SelectionMenuProps) {
  const { t } = useTranslation("reader");
  const { t: tMenus } = useTranslation("settings");
  const { containerRef, menuRef, position } = useAnchoredMenuPosition(anchorRect);
  const { copied, copy } = useCopiedFeedback(passageKey, onCopy);
  const menuConfig = useAtomValue(menuConfigAtom);
  const pluginActions = useAtomValue(selectionActionsAtom).filter((action) => action.state?.visible !== false);
  const systemItems = useSystemTextMenuItems(systemText);

  if (!anchorRect) return null;

  const askLabel = ask?.label ?? t("menu.askAi");
  const AskIcon = ask?.Icon ?? ChatCircleDots;
  const coreRun: Record<string, (() => void) | undefined> = {
    "core:copy": () => void copy(),
    "core:highlight": onHighlight,
    "core:underline": onUnderline,
    "core:addNote": onAddNote,
    "core:askAI": ask?.run,
  };
  // What the surface offers: an action without a handler is not there; Look
  // Up and Share exist where the host offers them.
  const systemById = new Map(systemItems.map((item) => [item.id, item] as const));
  const availableCore = CORE_MENU_ITEMS.selection
    .map((meta) => meta.id)
    .filter((id) => {
      if (id === "core:lookUp" || id === "core:share") return systemById.has(id);
      return coreRun[id] !== undefined;
    });
  const availablePluginIds = pluginInput ? pluginActions.map((action) => pluginMenuId(action.key)) : [];
  const availableAppIds = systemItems.filter((item) => !item.id.startsWith("core:")).map((item) => item.id);
  const layout = resolveSurfaceLayout(
    menuConfig.selection,
    [...availableCore, ...availablePluginIds, ...availableAppIds],
    {
      defaultOverflowIds: CORE_OVERFLOW_DEFAULTS.selection,
      defaultVisibleIds: pluginInput
        ? pluginActions.filter((action) => action.role === "lookup").map((action) => pluginMenuId(action.key))
        : [],
    },
  );

  const coreNodes: Record<string, ReactNode> = {
    "core:copy": (
      <Tooltip content={copied ? t("menu.copied") : t("menu.copySelection")} side="top">
        <IconButton
          label={copied ? t("menu.copied") : t("menu.copySelection")}
          size="sm"
          onClick={() => {
            void copy();
          }}
          className={cn(menuActionClass, copied && "bg-fill-strong text-fg")}
          icon={
            copied ? (
              <Check size={14} weight="regular" aria-hidden="true" />
            ) : (
              <Copy size={14} weight="regular" aria-hidden="true" />
            )
          }
        />
      </Tooltip>
    ),
    "core:highlight": (
      <Tooltip content={marksPausedReason ?? t("menu.highlight")} side="top">
        <IconButton
          label={t("menu.highlight")}
          size="sm"
          disabled={!!marksPausedReason}
          onClick={() => onHighlight?.()}
          className={menuActionClass}
          icon={<Highlighter size={14} weight="regular" aria-hidden="true" />}
        />
      </Tooltip>
    ),
    "core:underline": (
      <Tooltip content={marksPausedReason ?? t("menu.underline")} side="top">
        <IconButton
          label={t("menu.underline")}
          size="sm"
          disabled={!!marksPausedReason}
          onClick={() => onUnderline?.()}
          className={menuActionClass}
          icon={<TextUnderline size={14} weight="regular" aria-hidden="true" />}
        />
      </Tooltip>
    ),
    "core:addNote": (
      <Tooltip content={marksPausedReason ?? t("menu.addNote")} side="top">
        <IconButton
          label={t("menu.addNote")}
          size="sm"
          disabled={!!marksPausedReason}
          onClick={() => onAddNote?.()}
          className={menuActionClass}
          icon={<NotePencil size={14} weight="regular" aria-hidden="true" />}
        />
      </Tooltip>
    ),
    "core:askAI": ask && (
      <Tooltip content={askLabel} side="top">
        <IconButton
          label={askLabel}
          size="sm"
          onClick={ask.run}
          className={menuActionClass}
          icon={<AskIcon size={14} weight="regular" aria-hidden="true" />}
        />
      </Tooltip>
    ),
  };

  const overflowEntries = layout.overflow
    .map((id): MenuOverflowEntry | null => {
      const system = systemById.get(id);
      if (system) return { id, label: system.label, icon: system.renderIcon(15), run: system.run };
      if (id.startsWith("plugin:")) {
        const action = pluginActions.find((entry) => pluginMenuId(entry.key) === id);
        if (!action || !pluginInput) return null;
        return {
          id,
          label: contributionText(action.title),
          disabled: action.state?.enabled === false,
          checked: action.state?.checked,
          icon: renderPluginIcon(action.icon, 15),
          run: () =>
            void runPluginContribution(action.pluginId, action.pluginName, () => action.run(pluginInput), {
              presentation: action.presentation,
              owner: action.run,
            }),
        };
      }
      const meta = coreMenuMeta("selection", id);
      const run = coreRun[id];
      if (!meta || !run) return null;
      const named = id === "core:askAI" ? ask : undefined;
      const Icon = named?.Icon ?? meta.Icon;
      return {
        id,
        label: named?.label ?? String(tMenus(`menus.items.${meta.labelKey}` as never)),
        icon: <Icon size={15} weight="regular" aria-hidden="true" />,
        run,
        disabled: marksPausedReason && MARK_ACTIONS.has(id) ? true : undefined,
      };
    })
    .filter((entry): entry is MenuOverflowEntry => entry !== null);

  let renderedPluginBoundary = false;

  return (
    <FloatingBar
      containerRef={containerRef}
      menuRef={menuRef}
      position={position}
      label={t("menu.selectionActions")}
      className="max-w-[calc(100%-1.25rem)] flex-wrap"
    >
      {layout.visible.map((id) => {
        if (id.startsWith("plugin:")) {
          const action = pluginActions.find((entry) => pluginMenuId(entry.key) === id);
          if (!action || !pluginInput) return null;
          const divider = !renderedPluginBoundary ? <MenuDivider /> : null;
          renderedPluginBoundary = true;
          return (
            <span key={id} className="contents">
              {divider}
              <Tooltip content={contributionText(action.title)} side="top">
                <IconButton
                  label={contributionText(action.title)}
                  disabled={action.state?.enabled === false}
                  aria-pressed={action.state?.checked}
                  size="sm"
                  onClick={() =>
                    void runPluginContribution(action.pluginId, action.pluginName, () => action.run(pluginInput), {
                      presentation: action.presentation,
                      owner: action.run,
                    })
                  }
                  className={menuActionClass}
                  icon={renderPluginIcon(action.icon, 14)}
                />
              </Tooltip>
            </span>
          );
        }
        const system = systemById.get(id);
        if (system) {
          return (
            <Tooltip key={id} content={system.label} side="top">
              <IconButton
                label={system.label}
                size="sm"
                onClick={system.run}
                className={menuActionClass}
                icon={system.renderIcon(14)}
              />
            </Tooltip>
          );
        }
        const node = coreNodes[id];
        return node ? (
          <span key={id} className="contents">
            {node}
          </span>
        ) : null;
      })}
      <MenuOverflow entries={[...overflowEntries, ...extraEntries]} size="sm" />
    </FloatingBar>
  );
}
