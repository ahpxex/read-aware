/**
 * A plugin's button in a header bar (shelf or reader). Which bar holds it, and
 * what goes into the overflow menu, is the reader's choice
 * (docs/plugins/plugin-system.md §7) and the menu configuration's work.
 */
import { useState } from "react";
import { IconButton, Popover, Tooltip, iconButtonClassName } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { renderPluginIcon } from "../lib/plugin-icons";
import { declaredPluginViewSize, PLUGIN_POPOVER_WIDTH } from "../lib/plugin-view-layout";
import { showPluginFailureToast } from "../lib/plugin-toast";
import type { HeaderActionInput, RegisteredHeaderAction } from "../lib/plugin-types";
import { PluginViewRenderer } from "./PluginViewRenderer";
import { contributionText } from "@/i18n/plugin-text";
import { usePluginViewSource } from "../hooks/usePluginViewSource";
import { actionEnabled, actionVisible } from "../lib/plugin-action-state";

/**
 * One plugin header action as an inline button: page actions navigate, panel
 * actions show or hide their panel beside the book, popup actions open an
 * anchored Popover.
 */
export function PluginHeaderItem({
  action,
  input = {},
  onOpenPage,
  panel,
  buttonClassName,
  variant = "icon",
}: {
  action: RegisteredHeaderAction;
  input?: HeaderActionInput;
  onOpenPage?: (key: string) => void;
  /** The reader's hold on a panel action: whether it is on screen, and the way to show or hide it. */
  panel?: { shown: boolean; toggle: () => void };
  buttonClassName?: string;
  /** "toolbar": a phone bottom-toolbar slot whose popup opens upward. */
  variant?: "icon" | "toolbar";
}) {
  if (!actionVisible(action)) return null;
  if (action.surface === "shelf" && action.presentation === "page") {
    if (variant === "toolbar") {
      return (
        <IconButton
          size="toolbar"
          label={contributionText(action.title)}
          icon={renderPluginIcon(action.icon, 20)}
          disabled={!actionEnabled(action)}
          aria-pressed={action.state?.checked}
          onClick={() => onOpenPage?.(action.key)}
          className={cn(action.state?.checked && "text-fg", buttonClassName)}
        />
      );
    }
    return (
      <Tooltip content={contributionText(action.title)} side="bottom">
        <IconButton
          label={contributionText(action.title)}
          disabled={!actionEnabled(action)}
          aria-pressed={action.state?.checked}
          size="sm"
          onClick={() => onOpenPage?.(action.key)}
          className={cn(
            "relative text-fg-muted hover:text-fg before:absolute before:-inset-1 before:content-['']",
            buttonClassName,
          )}
          icon={renderPluginIcon(action.icon, 16)}
        />
      </Tooltip>
    );
  }
  if (action.presentation === "panel" && panel) {
    const toolbar = variant === "toolbar";
    const title = contributionText(action.title);
    const button = (
      <IconButton
        size={toolbar ? "toolbar" : "sm"}
        label={title}
        disabled={!actionEnabled(action) && !panel.shown}
        aria-pressed={panel.shown}
        onClick={panel.toggle}
        className={cn(panel.shown && "text-fg", buttonClassName)}
        icon={renderPluginIcon(action.icon, toolbar ? 20 : 18, panel.shown ? "bold" : "regular")}
      />
    );
    return toolbar ? (
      button
    ) : (
      <Tooltip content={title} side="bottom" className={buttonClassName}>
        {button}
      </Tooltip>
    );
  }
  return <PluginHeaderPopupButton action={action} input={input} buttonClassName={buttonClassName} variant={variant} />;
}

/** A pinned popup action: anchored Popover whose view loads when opened. */
function PluginHeaderPopupButton({
  action,
  input,
  buttonClassName,
  variant = "icon",
}: {
  action: RegisteredHeaderAction;
  input: HeaderActionInput;
  buttonClassName?: string;
  variant?: "icon" | "toolbar";
}) {
  const toolbar = variant === "toolbar";
  const [open, setOpen] = useState(false);
  const { view } = usePluginViewSource(
    action.view,
    open,
    () => action.view(input),
    () => {
      showPluginFailureToast(action.pluginName);
      setOpen(false);
    },
    input.book?.id ?? input.thread?.id,
  );

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="right"
      side={toolbar ? "top" : "bottom"}
      triggerLabel={contributionText(action.title)}
      triggerDisabled={!actionEnabled(action)}
      triggerPressed={action.state?.checked}
      triggerTooltip={toolbar ? undefined : contributionText(action.title)}
      className={cn(buttonClassName, toolbar && "block w-full")}
      triggerClassName={
        toolbar ? cn(iconButtonClassName({ size: "toolbar" }), (open || action.state?.checked) && "text-fg") : undefined
      }
      trigger={
        toolbar ? (
          renderPluginIcon(action.icon, 20)
        ) : (
          <span className="flex h-8 w-8 items-center justify-center rounded-control text-fg-muted hover:text-fg">
            {renderPluginIcon(action.icon, 16)}
          </span>
        )
      }
      panelClassName={cn(PLUGIN_POPOVER_WIDTH[declaredPluginViewSize(view) ?? "standard"], "max-w-[calc(100vw-2rem)]")}
    >
      <PluginViewRenderer view={view} onClose={() => setOpen(false)} className="max-h-[min(32rem,70vh)]" />
    </Popover>
  );
}
