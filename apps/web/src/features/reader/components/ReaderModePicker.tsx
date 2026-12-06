import { useState } from "react";
import { ListChecks } from "@phosphor-icons/react";
import type { ReadingModeSnapshot } from "@read-aware/core";
import { Popover, Select, Spinner, iconButtonClassName } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "../../../i18n";
import { menuOverflowRowClass } from "../../menus";

export function ReaderModePicker({
  mode,
  select,
  busy,
  variant = "icon",
}: {
  mode: ReadingModeSnapshot;
  select(key: string): Promise<boolean>;
  busy: boolean;
  /** "toolbar": a phone bottom-toolbar slot whose panel opens upward.
   *  "menuItem": a full-width row of a "More" menu, icon and label laid out
   *  like the plain rows around it. */
  variant?: "icon" | "toolbar" | "menuItem";
}) {
  const { t } = useTranslation("reader");
  const { t: tSettings } = useTranslation("settings");
  const [open, setOpen] = useState(false);
  const toolbar = variant === "toolbar";
  const menuItem = variant === "menuItem";
  return (
    <Popover
      align="right"
      side={toolbar ? "top" : "bottom"}
      open={open}
      onOpenChange={setOpen}
      // As a menu row the visible label names the button.
      triggerLabel={menuItem ? undefined : t("modeProvider")}
      triggerTooltip={toolbar || menuItem ? undefined : t("modeProvider")}
      trigger={
        menuItem ? (
          <>
            <span className="text-fg-muted">
              <ListChecks size={16} weight="regular" aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1 truncate">{tSettings("menus.items.navigator")}</span>
          </>
        ) : (
          <ListChecks size={toolbar ? 20 : 18} aria-hidden="true" />
        )
      }
      className={cn("pointer-events-auto", (toolbar || menuItem) && "block w-full")}
      triggerClassName={
        toolbar
          ? cn(iconButtonClassName({ size: "toolbar" }), open && "text-fg")
          : menuItem
            ? cn(menuOverflowRowClass, open && "bg-fg/5 text-fg")
            : "h-7 w-7 items-center justify-center rounded-control text-fg-muted transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg"
      }
      panelClassName="w-80 max-w-[calc(100vw-2rem)]"
    >
      <div className="flex items-end gap-2" aria-busy={busy}>
        <Select
          label={t("modeProvider")}
          value={mode.modeKey ?? ""}
          disabled={busy}
          className="min-w-0 flex-1"
          placeholder={t("modeProviderUnavailable")}
          options={mode.availableModes.map((provider) => ({ value: provider.key, label: provider.label }))}
          onChange={(key) => {
            void select(key).then((done) => {
              if (done) setOpen(false);
            });
          }}
        />
        {busy && <Spinner size="sm" />}
      </div>
    </Popover>
  );
}
