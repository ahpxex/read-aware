import { CaretRight } from "@phosphor-icons/react";
import { forwardRef, type ReactNode } from "react";
import { cn } from "./lib/cn";
import { Stack } from "./Stack";
import { Body } from "./typography/Body";
import { Caption } from "./typography/Caption";

type ItemListProps = {
  children: ReactNode;
  className?: string;
};

type ItemListItemProps = {
  title: ReactNode;
  subtitle?: ReactNode;
  /** Shows the whole subtitle, on as many lines as it takes, for a description worth reading; else it is cut to one. */
  wrapSubtitle?: boolean;
  /** A leading visual before the icon and title, e.g. a small cover thumbnail. */
  leading?: ReactNode;
  icon?: ReactNode;
  /**
   * Passive trailing content — tags, status icons, a spinner. It renders inside
   * the row's button when the row is clickable, so it must not be interactive.
   */
  accessories?: ReactNode;
  /**
   * Moves the accessories to a line of their own when the title does not fit
   * beside them, instead of cutting the title. For a row of a title and wide
   * accessories, such as a ChoiceGroup, whose words are longer in some
   * languages; a subtitle would take the whole line.
   */
  wrapAccessories?: boolean;
  /**
   * Interactive trailing controls (an IconButton, a menu). They render beside
   * the row's button rather than inside it — a button cannot hold another —
   * and stay their own tab stops; the row keeps one hover and selected fill.
   */
  actions?: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  selected?: boolean;
  disclosure?: "chevron" | "none";
  /** `compact` for a narrow column of short names to choose from, such as the books beside the notes. */
  density?: "standard" | "compact";
  className?: string;
};

/**
 * A row's words start and end where the rest of the page does; its fill and
 * its button reach 8px past them on both sides, so a list needs that much
 * padding around it. The white between rows is what tells them apart.
 */
export function ItemList({ children, className }: ItemListProps) {
  return <ul className={className}>{children}</ul>;
}

const ItemListItem = forwardRef<HTMLButtonElement, ItemListItemProps>(function ItemListItem(
  {
    title,
    subtitle,
    leading,
    icon,
    accessories,
    wrapSubtitle = false,
    wrapAccessories = false,
    actions,
    onClick,
    disabled,
    selected = false,
    disclosure = "chevron",
    density = "standard",
    className,
  },
  ref,
) {
  const compact = density === "compact";
  // A finger needs the whole row either way.
  const inset = compact ? "py-1.5 pointer-coarse:py-2.5" : "py-2.5";
  const content = (
    <>
      {leading}
      {/* An icon starts where the titles of the rows without one do. */}
      {icon && (
        <span className={cn("flex w-5 shrink-0 items-center text-fg-muted", compact ? "h-5" : "h-7")}>{icon}</span>
      )}
      <span className={cn("min-w-0 flex-1", wrapAccessories && "max-w-full basis-auto")}>
        <Body
          as="span"
          className={cn(
            "block truncate text-sm leading-5",
            compact && onClick && !selected ? "text-fg-muted transition-colors group-hover/row:text-fg" : "text-fg",
          )}
        >
          {title}
        </Body>
        {subtitle && (
          <Caption as="span" className={cn("mt-0.5 block text-fg-subtle", !wrapSubtitle && "truncate")}>
            {subtitle}
          </Caption>
        )}
      </span>
      {accessories && (
        <Stack direction="horizontal" gap="sm" align="center" className="shrink-0">
          {accessories}
        </Stack>
      )}
      {onClick && disclosure === "chevron" && (
        <CaretRight size={14} className="shrink-0 text-fg-subtle" aria-hidden="true" />
      )}
    </>
  );

  const wrap = wrapAccessories && "flex-wrap gap-y-1";
  const row = onClick ? (
    <button
      ref={ref}
      type="button"
      disabled={disabled}
      aria-current={selected || undefined}
      onClick={onClick}
      className={cn(
        "group/row -ml-2 flex min-w-0 items-center rounded-control pl-2 text-left focus-ring-inset disabled:opacity-40",
        compact ? "gap-2" : "gap-3",
        inset,
        actions ? "flex-1 pr-3" : "w-[calc(100%+1rem)] pr-2",
        wrap,
      )}
    >
      {content}
    </button>
  ) : (
    <div
      className={cn(
        "flex w-full min-w-0 items-center",
        compact ? "gap-2" : "gap-3",
        inset,
        actions && "flex-1 pr-3",
        wrap,
      )}
    >
      {content}
    </div>
  );

  // The fill belongs to the whole row, so hovering a trailing control still
  // reads as hovering this row. It is a rounded layer behind the content
  // rather than the row's own background, which would end with the words.
  const highlight = selected || Boolean(onClick);
  return (
    <li
      className={cn(
        highlight &&
          cn(
            "relative isolate transition-colors before:pointer-events-none before:absolute before:inset-y-0 before:-inset-x-2 before:-z-10 before:rounded-control before:transition-colors",
            // Firm enough to be seen on the page itself, whose color the quiet fill has.
            selected ? "before:bg-fill-strong" : "hover:before:bg-fg/5",
          ),
        actions && "flex items-center",
        className,
      )}
    >
      {row}
      {actions && (
        <Stack
          direction="horizontal"
          gap="sm"
          align="center"
          // Beside a description of several lines a control belongs to the title, as in a `SettingsRow`.
          className={cn("shrink-0", wrapSubtitle && "mt-2.5 h-5 self-start")}
        >
          {actions}
        </Stack>
      )}
    </li>
  );
});

ItemListItem.displayName = "ItemList.Item";
ItemList.Item = ItemListItem;
