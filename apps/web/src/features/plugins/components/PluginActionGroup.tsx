import { DotsThree } from "@phosphor-icons/react";
import { Button, buttonClassName, DropdownMenu, Stack } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "@/i18n";
import { renderPluginIcon } from "../lib/plugin-icons";
import { usePluginFieldRows } from "../hooks/usePluginSurface";
import { splitToolbarActions } from "../lib/plugin-actions";
import type { PluginAction } from "../lib/plugin-types";
import type { PluginResultRunner } from "./plugin-view-types";

type PluginActionGroupProps = {
  actions: PluginAction[];
  busy: boolean;
  align?: "start" | "end";
  /**
   * `buttons`: every action as a labeled button — inline `actions` blocks,
   * where the plugin composes the row itself.
   * `toolbar`: a view-level command row or a dialog footer — primary actions
   * inline as labeled buttons, everything else behind one "More" menu, so a
   * long action list neither wraps nor becomes a strip of icon-only buttons.
   */
  display?: "buttons" | "toolbar";
  /** Which way the "More" menu opens; a footer's opens upward. */
  menuSide?: "top" | "bottom";
  onResult: PluginResultRunner;
};

export function PluginActionGroup({
  actions,
  busy,
  align = "start",
  display = "buttons",
  menuSide = "bottom",
  onResult,
}: PluginActionGroupProps) {
  const { t } = useTranslation("plugins");
  // On a settings page they are the size of the buttons in the app's own rows.
  const size = usePluginFieldRows() ? "xs" : "sm";
  const { inline, overflow } =
    display === "toolbar" ? splitToolbarActions(actions) : { inline: actions, overflow: [] as PluginAction[] };

  return (
    <Stack direction="horizontal" gap="sm" align="center" justify={align === "end" ? "end" : "start"} wrap>
      {inline.map((action) => (
        <Button
          key={action.id}
          size={size}
          // Beside other commands a destructive one is told by its color, not by weight.
          variant={action.variant === "danger" ? "danger-outline" : (action.variant ?? "outline")}
          disabled={busy || action.disabled}
          onClick={() => void onResult(action.run)}
        >
          {action.icon && renderPluginIcon(action.icon, 14)}
          {action.label}
        </Button>
      ))}
      {overflow.length > 0 && (
        <DropdownMenu
          align={align === "end" ? "right" : "left"}
          side={menuSide}
          triggerLabel={t("viewer.more")}
          trigger={
            // The "More" control sits in the same row as the labeled outline
            // buttons, so it borrows the Button look verbatim (corners
            // included) instead of a hand-rolled bordered square.
            <span
              className={buttonClassName({
                variant: "outline",
                size,
                className: cn(size === "xs" ? "w-7 px-0" : "w-8 px-0", busy && "pointer-events-none opacity-40"),
              })}
              aria-disabled={busy || undefined}
            >
              <DotsThree size={18} weight="bold" aria-hidden="true" />
            </span>
          }
          items={overflow.map((action) => ({
            label: action.label,
            icon: action.icon ? renderPluginIcon(action.icon, 15) : undefined,
            destructive: action.variant === "danger",
            disabled: busy || action.disabled,
            onClick: () => void onResult(action.run),
          }))}
        />
      )}
    </Stack>
  );
}
