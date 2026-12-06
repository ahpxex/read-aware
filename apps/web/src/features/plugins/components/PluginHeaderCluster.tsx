/**
 * Plugin-contributed icon buttons for a header bar (shelf or reader).
 *
 * Placement is user-owned (docs/plugins/plugin-system.md §7): pinned actions render as
 * buttons (popup ones as anchored Popovers, page ones push the plugin page);
 * everything else collapses behind one overflow trigger whose entries open in
 * the Dialog host. Renders nothing when no plugin contributes to this surface.
 */
import { PuzzlePiece } from "@phosphor-icons/react";
import { useState } from "react";
import { useAtomValue } from "jotai";
import { DropdownMenu, IconButton, Popover, Tooltip, iconButtonClassName } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "../../../i18n";
import { openHeaderActionDialog } from "../lib/open-header-action";
import { renderPluginIcon } from "../lib/plugin-icons";
import { declaredPluginViewSize, PLUGIN_POPOVER_WIDTH } from "../lib/plugin-view-layout";
import { showPluginFailureToast } from "../lib/plugin-toast";
import type { HeaderActionInput, PluginHeaderSurface, RegisteredHeaderAction } from "../lib/plugin-types";
import { HEADER_PIN_LIMIT, headerActionsAtom, pluginPlacementAtom } from "../state/plugin-store";
import { PluginViewRenderer } from "./PluginViewRenderer";
import { contributionText } from "../../../i18n/plugin-text";
import { usePluginViewSource } from "../hooks/usePluginViewSource";
import { actionEnabled, actionVisible } from "../lib/plugin-action-state";

type PluginHeaderClusterProps = {
  surface: PluginHeaderSurface;
  /** Reader surface: the open book, forwarded to `view(input)`. */
  input?: HeaderActionInput;
  /** Shelf surface: navigates to a pinned action's full page. */
  onOpenPage?: (key: string) => void;
  /** Extra classes on each trigger (e.g. pointer-events fixes in overlays). */
  buttonClassName?: string;
};

export function PluginHeaderCluster({ surface, input = {}, onOpenPage, buttonClassName }: PluginHeaderClusterProps) {
  const { t } = useTranslation("plugins");
  const allActions = useAtomValue(headerActionsAtom);
  const placement = useAtomValue(pluginPlacementAtom);

  const actions = allActions.filter((action) => action.surface === surface && actionVisible(action));
  if (actions.length === 0) return null;

  const pinnedKeys = (
    surface === "shelf" ? placement.shelfHeader : surface === "reader" ? placement.readerHeader : []
  ).slice(0, HEADER_PIN_LIMIT);
  const pinned = pinnedKeys
    .map((key) => actions.find((action) => action.key === key))
    .filter((action): action is RegisteredHeaderAction => action !== undefined);
  const overflow = actions.filter((action) => !pinnedKeys.includes(action.key));

  const opensPage = (action: RegisteredHeaderAction) => surface === "shelf" && action.presentation === "page";

  return (
    <>
      {pinned.map((action) =>
        opensPage(action) ? (
          <Tooltip key={action.key} content={contributionText(action.title)} side="bottom">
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
        ) : (
          <PluginHeaderPopupButton key={action.key} action={action} input={input} buttonClassName={buttonClassName} />
        ),
      )}
      {overflow.length > 0 && (
        <DropdownMenu
          align="right"
          triggerLabel={t("menu.actions")}
          className={buttonClassName}
          trigger={
            <span className="flex h-8 w-8 items-center justify-center rounded-control text-fg-muted hover:text-fg">
              <PuzzlePiece size={16} weight="regular" aria-hidden="true" />
            </span>
          }
          items={overflow.map((action) => ({
            disabled: !actionEnabled(action),
            checked: action.state?.checked,
            label: contributionText(action.title),
            icon: renderPluginIcon(action.icon, 15),
            onClick: () => {
              if (opensPage(action)) onOpenPage?.(action.key);
              else void openHeaderActionDialog(action, input);
            },
          }))}
        />
      )}
    </>
  );
}

/**
 * One plugin header action as an inline button: page actions navigate, popup
 * actions open an anchored Popover. The menu-config surfaces render these
 * directly; the legacy cluster above composes them too.
 */
export function PluginHeaderItem({
  action,
  input = {},
  onOpenPage,
  buttonClassName,
  variant = "icon",
}: {
  action: RegisteredHeaderAction;
  input?: HeaderActionInput;
  onOpenPage?: (key: string) => void;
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
