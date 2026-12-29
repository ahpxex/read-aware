import type { ReactNode } from "react";
import { formatDate, useTranslation } from "@/i18n";

/** A month-day stamp with the time; the year only when it is not this one. */
function stamp(iso: string): string {
  const date = new Date(iso);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return formatDate(date, {
    ...(sameYear ? {} : { year: "numeric" }),
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * One dated entry of a thread: a note, or a question with its answer. Its
 * actions sit on the date line's right end, shown on hover or focus for a
 * mouse and always for touch, so what it says keeps its full width.
 */
export function ThreadEntry({
  id,
  at,
  edited = false,
  actions,
  children,
}: {
  /** Names an exchange (`data-exchange`), for scrolling to it. */
  id?: string;
  at: string;
  edited?: boolean;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation("ai");
  return (
    <li data-exchange={id} className="group px-1 py-1 contain-layout">
      <div className="flex h-6 items-center justify-between gap-2">
        <p className="text-eyebrow text-fg-subtle">
          {stamp(at)}
          {edited && ` · ${t("note.edited")}`}
        </p>
        {actions && (
          <div className="flex opacity-0 group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
            {actions}
          </div>
        )}
      </div>
      {children}
    </li>
  );
}
