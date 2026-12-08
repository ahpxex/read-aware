import { ChatCircleDots, Check, Copy, NotePencil, Trash } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { IconButton, Tooltip } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "../../../i18n";
import { useAskAiEnabled } from "../../ai/hooks/useAskAiEnabled";
import type { Highlight } from "../../annotations/lib/annotation-types";
import { PluginSelectionCluster } from "../../plugins/components/PluginSelectionCluster";
import type { SelectionActionInput } from "../../plugins/lib/plugin-types";
import { useAnchoredMenuPosition } from "../hooks/useAnchoredMenuPosition";
import { useSystemLookUp, type SystemTextHandlers } from "../hooks/useSystemTextActions";
import { HIGHLIGHT_COLORS } from "../lib/highlight-renderer";
import type { SelectionOverlayRect } from "../lib/selection-overlay";
import { SystemTextCluster } from "./SystemTextCluster";

type ReaderAnnotationMenuProps = {
  /** Anchor of the tapped highlight/underline, or null when nothing is active. */
  anchorRect: SelectionOverlayRect | null;
  activeColor: Highlight["color"];
  onRecolor: (color: Highlight["color"]) => void;
  onCopy: () => Promise<void> | void;
  onAddNote: () => void;
  onAskAI: () => void;
  onRemove: () => void;
  /** Annotation context for plugin-contributed actions (null hides them). */
  pluginInput?: SelectionActionInput | null;
  /** The operating system's text services for the marked passage (null hides them). */
  systemText?: SystemTextHandlers | null;
};

const COLOR_OPTIONS: Highlight["color"][] = ["yellow", "green", "blue", "pink"];

/** Hairline divider separating action groups within the bar. */
function MenuDivider() {
  return <span aria-hidden="true" className="mx-0.5 h-5 w-px shrink-0 bg-border" />;
}

/**
 * Actions for an existing mark. Tapping a highlight or underline in the reader
 * anchors this over it: recolor (the current colour is ringed), add a note, look
 * up, copy, ask AI, and remove.
 */
export function ReaderAnnotationMenu({
  anchorRect,
  activeColor,
  onRecolor,
  onCopy,
  onAddNote,
  onAskAI,
  onRemove,
  pluginInput = null,
  systemText = null,
}: ReaderAnnotationMenuProps) {
  const { t } = useTranslation("reader");
  const { containerRef, menuRef, position } = useAnchoredMenuPosition(anchorRect);
  const [copied, setCopied] = useState(false);
  const askEnabled = useAskAiEnabled();
  const systemLookUp = useSystemLookUp(systemText);
  const copyResetTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    setCopied(false);
    if (copyResetTimeoutRef.current != null) {
      window.clearTimeout(copyResetTimeoutRef.current);
      copyResetTimeoutRef.current = null;
    }
  }, [anchorRect]);

  useEffect(() => {
    return () => {
      if (copyResetTimeoutRef.current != null) {
        window.clearTimeout(copyResetTimeoutRef.current);
      }
    };
  }, []);

  if (!anchorRect) return null;

  const actionButtonClass = "rounded-control text-fg-muted hover:bg-fg/5 hover:text-fg focus-visible:ring-fg";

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

  return (
    <div ref={containerRef} aria-hidden="true" className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
      <div
        ref={menuRef}
        className="ra-motion-overlay-pop pointer-events-auto absolute flex items-center gap-0.5 rounded-surface border border-border bg-[var(--ra-main-surface-color)] p-1 shadow-[0_4px_16px_-6px_rgba(28,25,23,0.25)]"
        style={position}
      >
        {COLOR_OPTIONS.map((color) => (
          <Tooltip key={color} content={t(`colors.${color}`)} side="top">
            {/* oxlint-disable-next-line react/forbid-elements -- highlight color swatch action in the floating annotation menu */}
            <button
              type="button"
              aria-label={t("recolor", { color: t(`colors.${color}`) })}
              onClick={() => onRecolor(color)}
              className="flex h-7 w-7 items-center justify-center rounded-control transition-colors hover:bg-fg/5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg"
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
        <Tooltip content={t("menu.addNote")} side="top">
          <IconButton
            label={t("menu.addNote")}
            size="sm"
            onClick={onAddNote}
            className={actionButtonClass}
            icon={<NotePencil size={14} weight="regular" aria-hidden="true" />}
          />
        </Tooltip>
        <Tooltip content={copied ? t("menu.copied") : t("menu.copy")} side="top">
          <IconButton
            label={copied ? t("menu.copied") : t("menu.copy")}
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
        {askEnabled && (
          <Tooltip content={t("menu.askAi")} side="top">
            <IconButton
              label={t("menu.askAi")}
              size="sm"
              onClick={onAskAI}
              className={actionButtonClass}
              icon={<ChatCircleDots size={14} weight="regular" aria-hidden="true" />}
            />
          </Tooltip>
        )}

        <SystemTextCluster handlers={systemText} />
        <PluginSelectionCluster input={pluginInput} divider={<MenuDivider />} systemLookUp={systemLookUp} />

        <MenuDivider />
        <Tooltip content={t("menu.remove")} side="top">
          <IconButton
            label={t("menu.remove")}
            size="sm"
            onClick={onRemove}
            className={actionButtonClass}
            icon={<Trash size={14} weight="regular" aria-hidden="true" />}
          />
        </Tooltip>
      </div>
    </div>
  );
}
