import { ChatCircleDots, Check, Copy, NotePencil, Trash } from "@phosphor-icons/react";
import { IconButton, Tooltip } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "@/i18n";
import { HIGHLIGHT_COLORS, MARK_COLORS, type Highlight } from "@/features/annotations";
import { FINGER_SIZE } from "@/features/menus";
import { PluginSelectionCluster, type SelectionActionInput } from "@/features/plugins";
import { useAnchoredMenuPosition } from "../hooks/useAnchoredMenuPosition";
import { useCopiedFeedback, type CopyAction } from "../hooks/useCopiedFeedback";
import type { SelectionOverlayRect } from "../lib/selection-text";
import type { SystemTextHandlers } from "../lib/system-text-handlers";
import { FloatingBar, MenuDivider, menuActionClass } from "./menu-chrome";
import type { SelectionMenuAsk } from "./SelectionMenu";
import { SystemTextCluster } from "./SystemTextCluster";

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
 * passes handlers for.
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
  const { containerRef, menuRef, position } = useAnchoredMenuPosition(anchorRect);
  const { copied, copy } = useCopiedFeedback(passageKey, onCopy);

  if (!anchorRect) return null;

  const askLabel = ask?.label ?? t("menu.askAi");
  const AskIcon = ask?.Icon ?? ChatCircleDots;

  return (
    <FloatingBar containerRef={containerRef} menuRef={menuRef} position={position} label={t("menu.markActions")}>
      {MARK_COLORS.map((color) => (
        <Tooltip key={color} content={t(`colors.${color}`)} side="top">
          {/* oxlint-disable-next-line react/forbid-elements -- highlight color swatch action in the floating annotation menu */}
          <button
            type="button"
            aria-label={t("recolor", { color: t(`colors.${color}`) })}
            onClick={() => onRecolor(color)}
            className={cn(
              "flex h-7 w-7 items-center justify-center rounded-control transition-colors hover:bg-fg/5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg",
              FINGER_SIZE,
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

      <MenuDivider />
      {onAddNote && (
        <Tooltip content={t("menu.addNote")} side="top">
          <IconButton
            label={t("menu.addNote")}
            size="sm"
            onClick={onAddNote}
            className={menuActionClass}
            icon={<NotePencil size={14} weight="regular" aria-hidden="true" />}
          />
        </Tooltip>
      )}
      <Tooltip content={copied ? t("menu.copied") : t("menu.copy")} side="top">
        <IconButton
          label={copied ? t("menu.copied") : t("menu.copy")}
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
      {ask && (
        <Tooltip content={askLabel} side="top">
          <IconButton
            label={askLabel}
            size="sm"
            onClick={ask.run}
            className={menuActionClass}
            icon={<AskIcon size={14} weight="regular" aria-hidden="true" />}
          />
        </Tooltip>
      )}

      <SystemTextCluster handlers={systemText} />
      <PluginSelectionCluster input={pluginInput} divider={<MenuDivider />} />

      <MenuDivider />
      <Tooltip content={t("menu.remove")} side="top">
        <IconButton
          label={t("menu.remove")}
          size="sm"
          onClick={onRemove}
          className={menuActionClass}
          icon={<Trash size={14} weight="regular" aria-hidden="true" />}
        />
      </Tooltip>
    </FloatingBar>
  );
}
