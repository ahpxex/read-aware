import { ChatCircleDots, Check, Copy, NotePencil, Trash } from "@phosphor-icons/react";
import { useAtomValue } from "jotai";
import { Tooltip } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "@/i18n";
import { HIGHLIGHT_COLORS, MARK_COLORS, type Highlight } from "@/features/annotations";
import { CORE_OVERFLOW_DEFAULTS, FINGER_SIZE, menuConfigAtom, resolveSurfaceLayout } from "@/features/menus";
import type { SelectionActionInput } from "@/features/plugins";
import { useContributedActions } from "../hooks/useContributedActions";
import { useCopiedFeedback, type CopyAction } from "../hooks/useCopiedFeedback";
import { type BarAction, isPluginAction } from "../lib/bar-action";
import type { SelectionOverlayRect } from "../lib/selection-text";
import type { SystemTextHandlers } from "../lib/system-text-handlers";
import { ActionBar } from "./ActionBar";
import type { SelectionMenuAsk } from "./SelectionMenu";

export type MarkMenuProps = {
  /** Anchor of the tapped highlight/underline, or null when nothing is active. */
  anchorRect: SelectionOverlayRect | null;
  /** Names the mark acted on, so "Copied" never carries over to another. */
  passageKey: string;
  activeColor: Highlight["color"];
  onRecolor: (color: Highlight["color"]) => void;
  onCopy: CopyAction;
  onAddNote?: () => void;
  ask?: SelectionMenuAsk;
  onRemove: () => void;
  /** Annotation context for plugin-contributed actions (null hides them). */
  pluginInput?: SelectionActionInput | null;
  /** The operating system's text services for the marked passage (null hides them). */
  systemText?: SystemTextHandlers | null;
};

/**
 * Actions for an existing mark, in a book and on a reply. Tapping a highlight
 * or underline anchors this over it: recolor (the current colour is ringed),
 * add a note, look up, copy, ask, and remove. A surface offers the actions it
 * passes handlers for. The system's text services and the plugins' actions
 * show in the bar or behind "more" as the user arranged them for the selection
 * menu; the colors and removing the mark are always in the bar.
 */
export function MarkMenu({
  anchorRect,
  passageKey,
  activeColor,
  onRecolor,
  onCopy,
  onAddNote,
  ask,
  onRemove,
  pluginInput = null,
  systemText = null,
}: MarkMenuProps) {
  const { t } = useTranslation("reader");
  const { copied, copy } = useCopiedFeedback(passageKey, onCopy);
  const menuConfig = useAtomValue(menuConfigAtom);
  const contributed = useContributedActions(pluginInput, systemText);

  if (!anchorRect) return null;

  const AskIcon = ask?.Icon ?? ChatCircleDots;
  const own: BarAction[] = [
    ...(onAddNote
      ? [
          {
            id: "core:addNote",
            label: t("menu.addNote"),
            renderIcon: (size: number) => <NotePencil size={size} weight="regular" aria-hidden="true" />,
            run: onAddNote,
          },
        ]
      : []),
    {
      id: "core:copy",
      label: copied ? t("menu.copied") : t("menu.copy"),
      done: copied,
      renderIcon: (size) =>
        copied ? (
          <Check size={size} weight="regular" aria-hidden="true" />
        ) : (
          <Copy size={size} weight="regular" aria-hidden="true" />
        ),
      run: () => void copy(),
    },
    ...(ask
      ? [
          {
            id: "core:askAI",
            label: ask.label ?? t("menu.askAi"),
            renderIcon: (size: number) => <AskIcon size={size} weight="regular" aria-hidden="true" />,
            run: ask.run,
          },
        ]
      : []),
  ];

  const byId = new Map([...contributed.system, ...contributed.plugin].map((action) => [action.id, action] as const));
  const layout = resolveSurfaceLayout(menuConfig.selection, [...byId.keys()], {
    defaultOverflowIds: CORE_OVERFLOW_DEFAULTS.selection,
    defaultVisibleIds: contributed.lookupIds,
  });
  const visible = layout.visible.map((id) => byId.get(id)!);

  return (
    <ActionBar
      anchorRect={anchorRect}
      label={t("menu.markActions")}
      lead={MARK_COLORS.map((color) => (
        <Tooltip key={color} content={t(`colors.${color}`)} side="top">
          {/* oxlint-disable-next-line react/forbid-elements -- highlight color swatch action in the floating annotation menu */}
          <button
            type="button"
            aria-label={t("recolor", { color: t(`colors.${color}`) })}
            onClick={() => onRecolor(color)}
            className={cn(
              "flex h-7 w-7 items-center justify-center rounded-control transition-colors hover:bg-fg/5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg",
              FINGER_SIZE,
              // Narrower than the actions (FINGER_SIZES), to leave them room.
              "pointer-coarse:w-9",
            )}
          >
            <span
              className={cn(
                "block h-4 w-4 rounded-full ring-1 ring-inset",
                color === activeColor ? "ring-fg" : "ring-black/15 dark:ring-white/20",
              )}
              style={{ backgroundColor: HIGHLIGHT_COLORS[color] }}
            />
          </button>
        </Tooltip>
      ))}
      actions={[
        ...own,
        ...visible.filter((action) => !isPluginAction(action)),
        // Behind one divider, whatever the arrangement puts between them.
        ...visible.filter(isPluginAction),
      ]}
      overflow={layout.overflow.map((id) => byId.get(id)!)}
      trail={{
        id: "core:remove",
        label: t("menu.remove"),
        renderIcon: (size) => <Trash size={size} weight="regular" aria-hidden="true" />,
        run: onRemove,
      }}
    />
  );
}
