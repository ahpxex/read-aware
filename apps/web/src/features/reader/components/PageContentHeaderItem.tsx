/** A page content's button in the reader's header or a phone's toolbar, with its panel. */
import { useState } from "react";
import { iconButtonClassName, Popover } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { contributionText } from "@/i18n/plugin-text";
import { type HeaderActionInput, type RegisteredHeaderAction, renderPluginIcon } from "@/features/plugins";
import { usePageContentChoice } from "../hooks/usePageContentChoice";
import { PageContentPanel } from "./PageContentPanel";

type PageContentHeaderItemProps = {
  action: RegisteredHeaderAction;
  book: NonNullable<HeaderActionInput["book"]>;
  /** "toolbar": a phone's bottom toolbar, whose panel opens upward. */
  variant?: "icon" | "toolbar";
};

export function PageContentHeaderItem({ action, book, variant = "icon" }: PageContentHeaderItemProps) {
  const [open, setOpen] = useState(false);
  const { placements } = usePageContentChoice(book.id);
  const shown = placements.has(action.pageContent ?? "");
  const toolbar = variant === "toolbar";
  const title = contributionText(action.title);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="right"
      side={toolbar ? "top" : "bottom"}
      triggerLabel={title}
      triggerPressed={shown}
      triggerTooltip={toolbar ? undefined : title}
      className={cn("pointer-events-auto", toolbar && "block w-full")}
      triggerClassName={cn(iconButtonClassName({ size: toolbar ? "toolbar" : "sm" }), (open || shown) && "text-fg")}
      trigger={renderPluginIcon(action.icon, toolbar ? 20 : 18, shown ? "bold" : "regular")}
      panelClassName="w-72 max-w-[calc(100vw-2rem)]"
    >
      <PageContentPanel action={action} book={book} onClose={() => setOpen(false)} />
    </Popover>
  );
}
