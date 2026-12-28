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
  className?: string;
};

/**
 * A row's words and its hairline start and end where the rest of the page
 * does; its fill and its button reach 8px past them on both sides, so a list
 * needs that much padding around it.
 *
 * Rows are separated by square hairlines. A highlighted row (hovered or
 * selected) shows a rounded fill instead, so the hairlines touching it step
 * aside rather than cut across its corners.
 */
export function ItemList({ children, className }: ItemListProps) {
  return (
    <ul
      className={cn(
        "divide-y divide-border/60",
        "[&>[data-highlight]:hover]:border-transparent [&>:has(+[data-highlight]:hover)]:border-transparent",
        "[&>[data-selected]]:border-transparent [&>:has(+[data-selected])]:border-transparent",
        className,
      )}
    >
      {children}
    </ul>
  );
}

const ItemListItem = forwardRef<HTMLButtonElement, ItemListItemProps>(function ItemListItem(
  {
    title,
    subtitle,
    icon,
    accessories,
    wrapAccessories = false,
    actions,
    onClick,
    disabled,
    selected = false,
    disclosure = "chevron",
    className,
  },
  ref,
) {
  const content = (
    <>
      {/* An icon starts where the titles of the rows without one do. */}
      {icon && <span className="flex h-7 w-5 shrink-0 items-center text-fg-muted">{icon}</span>}
      <span className={cn("min-w-0 flex-1", wrapAccessories && "max-w-full basis-auto")}>
        <Body as="span" className="block truncate text-sm text-fg">
          {title}
        </Body>
        {subtitle && (
          <Caption as="span" className="mt-0.5 block truncate text-fg-subtle">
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
        "-ml-2 flex min-w-0 items-center gap-3 rounded-control py-2.5 pl-2 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-fg disabled:opacity-40",
        actions ? "flex-1 pr-3" : "w-[calc(100%+1rem)] pr-2",
        wrap,
      )}
    >
      {content}
    </button>
  ) : (
    <div className={cn("flex w-full min-w-0 items-center gap-3 py-2.5", actions && "flex-1 pr-3", wrap)}>{content}</div>
  );

  // The fill belongs to the whole row, so hovering a trailing control still
  // reads as hovering this row. It is a rounded layer behind the content
  // rather than the row's own background: the row keeps its square hairline,
  // which a rounded border box would bend at the corners.
  const highlight = selected || Boolean(onClick);
  return (
    <li
      data-highlight={highlight || undefined}
      data-selected={selected || undefined}
      className={cn(
        highlight &&
          cn(
            "relative isolate transition-colors before:pointer-events-none before:absolute before:inset-y-0 before:-inset-x-2 before:-z-10 before:rounded-control before:transition-colors",
            selected ? "before:bg-fill" : "hover:before:bg-fg/5",
          ),
        actions && "flex items-center",
        className,
      )}
    >
      {row}
      {actions && (
        <Stack direction="horizontal" gap="sm" align="center" className="shrink-0">
          {actions}
        </Stack>
      )}
    </li>
  );
});

ItemListItem.displayName = "ItemList.Item";
ItemList.Item = ItemListItem;
