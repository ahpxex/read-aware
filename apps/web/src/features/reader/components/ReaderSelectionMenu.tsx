import { ChatCircleDots, Check, Copy, Highlighter, NotePencil, TextUnderline } from "@phosphor-icons/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useAtomValue } from "jotai";
import { IconButton, Tooltip } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "@/i18n";
import { useAskAiEnabled } from "@/features/ai/hooks/useAskAiEnabled";
import { MenuOverflow, type MenuOverflowEntry } from "@/features/menus/components/MenuOverflow";
import { CORE_MENU_ITEMS, coreMenuMeta } from "@/features/menus/lib/menu-registry";
import {
  CORE_OVERFLOW_DEFAULTS,
  menuConfigAtom,
  pluginMenuId,
  resolveSurfaceLayout,
} from "@/features/menus/state/menu-config";
import { renderPluginIcon } from "@/features/plugins/lib/plugin-icons";
import { runPluginContribution } from "@/features/plugins/lib/run-result";
import type { SelectionActionInput } from "@/features/plugins/lib/plugin-types";
import { selectionActionsAtom } from "@/features/plugins/state/plugin-store";
import { useAnchoredMenuPosition } from "../hooks/useAnchoredMenuPosition";
import { useSystemTextMenuItems, type SystemTextHandlers } from "../hooks/useSystemTextActions";
import type { ReaderSelectionState } from "../lib/selection-overlay";
import { contributionText } from "@/i18n/plugin-text";
import { useReadingAiControls } from "@/features/ai/hooks/useReadingAiControls";
import { READING_AI_ICONS } from "@/features/ai/lib/reading-ai-icons";

/**
 * 菜单只消费选区的锚点/文本/CFI —— 收窄类型后，逐句模式可以把静息句
 * 合成为同一形状喂进来，共用整套动作与用户自定义排布。
 */
export type ReaderSelectionMenuTarget = Pick<ReaderSelectionState, "anchorRect" | "cfiRange" | "text" | "captured"> & {
  context?: string;
};

type ReaderSelectionMenuProps = {
  selection: ReaderSelectionMenuTarget | null;
  onCopy: () => Promise<void> | void;
  /** One-click highlight (default color) — applied immediately, no extra step. */
  onHighlight?: () => void;
  onUnderline?: () => void;
  onAddNote?: () => void;
  onAskAI?: () => void;
  /** When false, legacy core actions other than copy are hidden. */
  allowAnnotations?: boolean;
  /**
   * New marks and notes wait (the book was removed and not kept): their
   * actions stay in place, disabled, and their tooltips say why.
   */
  marksPaused?: boolean;
  /** Selection context for plugin-contributed actions (null hides them). */
  pluginInput?: SelectionActionInput | null;
  /** The operating system's text services for this passage (null hides them). */
  systemText?: SystemTextHandlers | null;
};

/** The actions that write a mark or a note, which wait while marks are paused. */
const MARK_ACTIONS = new Set(["core:highlight", "core:underline", "core:addNote"]);

/** Hairline divider separating action groups within the bar. */
function MenuDivider() {
  return <span aria-hidden="true" className="mx-0.5 h-5 w-px shrink-0 bg-border" />;
}

/**
 * The selection action bar — item set, order, and overflow are user-arranged
 * (settings → Menus), core and plugin actions interleaved alike.
 */
export function ReaderSelectionMenu({
  selection,
  onCopy,
  onHighlight,
  onUnderline,
  onAddNote,
  onAskAI,
  allowAnnotations = true,
  marksPaused = false,
  pluginInput = null,
  systemText = null,
}: ReaderSelectionMenuProps) {
  const { t } = useTranslation("reader");
  const { t: tMenus } = useTranslation("settings");
  const { containerRef, menuRef, position } = useAnchoredMenuPosition(selection?.anchorRect);
  const copyResetTimeoutRef = useRef<number | null>(null);
  const [copied, setCopied] = useState(false);
  const askEnabled = useAskAiEnabled();
  const readingAi = useReadingAiControls(!!selection, selection?.captured?.id ?? null);
  const menuConfig = useAtomValue(menuConfigAtom);
  const pluginActions = useAtomValue(selectionActionsAtom).filter((action) => action.state?.visible !== false);
  const systemItems = useSystemTextMenuItems(systemText);

  useEffect(() => {
    return () => {
      if (copyResetTimeoutRef.current != null) {
        window.clearTimeout(copyResetTimeoutRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setCopied(false);
    if (copyResetTimeoutRef.current != null) {
      window.clearTimeout(copyResetTimeoutRef.current);
      copyResetTimeoutRef.current = null;
    }
  }, [selection?.cfiRange, selection?.text]);

  if (!selection?.anchorRect) return null;

  async function handleCopy() {
    await onCopy();
    setCopied(true);
    if (copyResetTimeoutRef.current != null) {
      window.clearTimeout(copyResetTimeoutRef.current);
    }
    copyResetTimeoutRef.current = window.setTimeout(() => {
      setCopied(false);
      copyResetTimeoutRef.current = null;
    }, 1200);
  }

  // Quiet, monochrome ghost button — matches the design system's menu surfaces.
  const actionButtonClass = "rounded-control text-fg-muted hover:bg-fg/5 hover:text-fg focus-visible:ring-fg";

  // Availability gates: fixed-layout books offer copy (and the system text
  // services, which only read the text) without marks; Ask AI needs a key;
  // Look Up and Share exist where the host offers them.
  const systemById = new Map(systemItems.map((item) => [item.id, item] as const));
  const availableCore = CORE_MENU_ITEMS.selection
    .map((meta) => meta.id)
    .filter((id) => {
      if (id === "core:lookUp" || id === "core:share") return systemById.has(id);
      if (!allowAnnotations && id !== "core:copy") return false;
      if (id === "core:askAI" && !askEnabled) return false;
      return true;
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
            void handleCopy();
          }}
          className={cn(actionButtonClass, copied && "bg-fill-strong text-fg")}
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
      <Tooltip content={marksPaused ? t("bookRemoved.marksPaused") : t("menu.highlight")} side="top">
        <IconButton
          label={t("menu.highlight")}
          size="sm"
          disabled={marksPaused}
          onClick={() => onHighlight?.()}
          className={actionButtonClass}
          icon={<Highlighter size={14} weight="regular" aria-hidden="true" />}
        />
      </Tooltip>
    ),
    "core:underline": (
      <Tooltip content={marksPaused ? t("bookRemoved.marksPaused") : t("menu.underline")} side="top">
        <IconButton
          label={t("menu.underline")}
          size="sm"
          disabled={marksPaused}
          onClick={() => onUnderline?.()}
          className={actionButtonClass}
          icon={<TextUnderline size={14} weight="regular" aria-hidden="true" />}
        />
      </Tooltip>
    ),
    "core:addNote": (
      <Tooltip content={marksPaused ? t("bookRemoved.marksPaused") : t("menu.addNote")} side="top">
        <IconButton
          label={t("menu.addNote")}
          size="sm"
          disabled={marksPaused}
          onClick={() => onAddNote?.()}
          className={actionButtonClass}
          icon={<NotePencil size={14} weight="regular" aria-hidden="true" />}
        />
      </Tooltip>
    ),
    "core:askAI": (
      <Tooltip content={t("menu.askAi")} side="top">
        <IconButton
          label={t("menu.askAi")}
          size="sm"
          onClick={() => onAskAI?.()}
          className={actionButtonClass}
          icon={<ChatCircleDots size={14} weight="regular" aria-hidden="true" />}
        />
      </Tooltip>
    ),
  };

  const coreRun: Record<string, (() => void) | undefined> = {
    "core:copy": () => void handleCopy(),
    "core:highlight": onHighlight,
    "core:underline": onUnderline,
    "core:addNote": onAddNote,
    "core:askAI": onAskAI,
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
      return {
        id,
        label: String(tMenus(`menus.items.${meta.labelKey}` as never)),
        icon: <meta.Icon size={15} weight="regular" aria-hidden="true" />,
        run,
        disabled: marksPaused && MARK_ACTIONS.has(id) ? true : undefined,
      };
    })
    .filter((entry): entry is MenuOverflowEntry => entry !== null);

  let renderedPluginBoundary = false;

  return (
    <div ref={containerRef} className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
      <div
        ref={menuRef}
        className="ra-motion-overlay-pop pointer-events-auto absolute flex max-w-[calc(100%-1.25rem)] flex-wrap items-center gap-0.5 rounded-surface border border-border bg-[var(--ra-main-surface-color)] p-1 shadow-[0_4px_16px_-6px_rgba(28,25,23,0.25)]"
        style={position}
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
                    className={actionButtonClass}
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
                  className={actionButtonClass}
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
        <MenuOverflow
          entries={[
            ...overflowEntries,
            ...readingAi.actions.map((action) => {
              const Icon = READING_AI_ICONS[action];
              return {
                id: `reading-ai:${action}`,
                label: tMenus(`ai.featureList.${action}.label`),
                icon: <Icon size={15} weight="regular" aria-hidden="true" />,
                disabled: readingAi.disabled(action),
                run: () => {
                  void readingAi.run(action).catch(readingAi.report);
                },
              };
            }),
          ]}
          size="sm"
        />
      </div>
    </div>
  );
}
