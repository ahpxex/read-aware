import {
  ChatCircleDots,
  Check,
  Copy,
  Highlighter,
  NotePencil,
  TextUnderline,
  type Icon as PhosphorIcon,
} from "@phosphor-icons/react";
import { useAtomValue } from "jotai";
import { useTranslation } from "@/i18n";
import {
  CORE_MENU_ITEMS,
  CORE_OVERFLOW_DEFAULTS,
  coreMenuMeta,
  menuConfigAtom,
  resolveSurfaceLayout,
} from "@/features/menus";
import { glancingActionsAtom, type SelectionActionInput } from "@/features/plugins";
import { useContributedActions } from "../hooks/useContributedActions";
import { useCopiedFeedback, type CopyAction } from "../hooks/useCopiedFeedback";
import type { BarAction } from "../lib/bar-action";
import type { SelectionOverlayRect } from "../lib/selection-text";
import type { SystemTextHandlers } from "../lib/system-text-handlers";
import { ActionBar } from "./ActionBar";

/** Asking about the words: in a book "Talk this over", in a chat the reply to them. */
export type SelectionMenuAsk = {
  run: () => void;
  /** Named for the surface; "Talk this over" by default. */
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
  /** The built-in actions only this surface performs, by the id they are arranged under. */
  ownActions?: readonly SelectionMenuOwnAction[];
  /** The reader's saved questions, on a surface that can ask them. */
  questions?: readonly BarAction[];
  /** Goes to where the questions are written; the last thing behind "more". */
  manageQuestions?: BarAction;
};

export type SelectionMenuOwnAction = { id: string; run: () => void; disabled?: boolean };

const NO_ACTIONS: readonly SelectionMenuOwnAction[] = [];
const NO_QUESTIONS: readonly BarAction[] = [];

/**
 * The action bar over selected words, in a book and in a chat — item set,
 * order, and overflow are user-arranged (settings → Menus), core and plugin
 * actions and the reader's saved questions interleaved alike. A surface offers the actions it passes handlers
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
  ownActions = NO_ACTIONS,
  questions = NO_QUESTIONS,
  manageQuestions,
}: SelectionMenuProps) {
  const { t } = useTranslation("reader");
  const { t: tMenus } = useTranslation("settings");
  const { copied, copy } = useCopiedFeedback(passageKey, onCopy);
  const menuConfig = useAtomValue(menuConfigAtom);
  const glancing = useAtomValue(glancingActionsAtom);
  const contributed = useContributedActions(pluginInput, systemText);

  if (!anchorRect) return null;

  /** A built-in action; one the surface has no handler for is not there. */
  const core = (
    id: string,
    label: string,
    Icon: PhosphorIcon,
    run: (() => void) | undefined,
    more: Partial<BarAction> = {},
  ): BarAction[] => {
    const meta = coreMenuMeta("selection", id);
    if (!run) return [];
    return [
      {
        id,
        label,
        rowLabel: meta ? String(tMenus(`menus.items.${meta.labelKey}` as never)) : label,
        renderIcon: (size) => <Icon size={size} weight="regular" aria-hidden="true" />,
        run,
        ...more,
      },
    ];
  };
  // The actions that write a mark or a note wait while marks are paused.
  const paused = { disabled: marksPausedReason ? true : undefined, tooltip: marksPausedReason };
  const own = [
    ...core(
      "core:copy",
      copied ? t("menu.copied") : t("menu.copySelection"),
      copied ? Check : Copy,
      () => void copy(),
      { done: copied },
    ),
    ...core("core:highlight", t("menu.highlight"), Highlighter, onHighlight, paused),
    ...core("core:underline", t("menu.underline"), TextUnderline, onUnderline, paused),
    ...core("core:addNote", t("menu.addNote"), NotePencil, onAddNote, paused),
    ...core(
      "core:askAI",
      ask?.label ?? t("menu.askAi"),
      ask?.Icon ?? ChatCircleDots,
      ask?.run,
      ask?.label ? { rowLabel: ask.label } : {},
    ),
    ...ownActions.flatMap(({ id, run, disabled }) => {
      const meta = coreMenuMeta("selection", id);
      return meta
        ? core(id, String(tMenus(`menus.items.${meta.labelKey}` as never)), meta.Icon, run, { disabled })
        : [];
    }),
  ];

  const byId = new Map(
    [...own, ...questions, ...contributed.system, ...contributed.plugin].map((action) => [action.id, action] as const),
  );
  // Unarranged ids keep this order: the built-in ones in the registry's, then the questions, the plugins' and the text apps.
  const coreIds = CORE_MENU_ITEMS.selection.map((meta) => meta.id).filter((id) => byId.has(id));
  const layout = resolveSurfaceLayout(
    menuConfig.selection,
    [
      ...new Set([
        ...coreIds,
        ...questions.map((action) => action.id),
        ...contributed.plugin.map((action) => action.id),
        ...contributed.system.map((action) => action.id),
      ]),
    ],
    {
      defaultOverflowIds: CORE_OVERFLOW_DEFAULTS.selection,
      defaultVisibleIds: contributed.lookupIds,
    },
  );

  return (
    <ActionBar
      anchorRect={anchorRect}
      label={t("menu.selectionActions")}
      actions={layout.visible.map((id) => byId.get(id)!)}
      overflow={layout.overflow.map((id) => byId.get(id)!)}
      overflowEnd={manageQuestions}
      glance={
        glancing.length > 0 && pluginInput ? { actions: glancing, input: pluginInput, key: passageKey } : undefined
      }
    />
  );
}
