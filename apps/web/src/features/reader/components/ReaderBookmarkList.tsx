import { useState } from "react";
import { BookmarkSimple, DotsThree } from "@phosphor-icons/react";
import type { Bookmark } from "@read-aware/core";
import { DropdownMenu, TextField, iconButtonClassName } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { formatDate, useTranslation } from "@/i18n";

export type ReaderBookmarks = {
  bookmarks: Bookmark[] | null;
  /** The read failed: the list says so, in place of the bookmarks it could not read. */
  failed: boolean;
  /** What the failed read threw, for `describeError`. */
  error?: unknown;
  /** Read the bookmarks again; offered only when the failure is retryable. */
  onRetry?: () => void;
  onOpen: (bookmark: Bookmark) => void;
  /** Resolves true once the store has the new name; false when it refused it (and said so). */
  onRename: (bookmark: Bookmark, name: string) => Promise<boolean>;
  onRemove: (bookmark: Bookmark) => void;
};

/**
 * One bookmark among the notes list's marks: a bookmark glyph where an
 * annotation has its color rule, the name, then the date. Rename happens in
 * place: the field closes once the store has the name, and a rename it
 * refused keeps what was typed, to save again. The actions sit in a menu that
 * touch can reach too.
 */
export function BookmarkRow({
  bookmark,
  onOpen,
  onRename,
  onRemove,
}: {
  bookmark: Bookmark;
} & Pick<ReaderBookmarks, "onOpen" | "onRename" | "onRemove">) {
  const { t } = useTranslation("reader");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(bookmark.name);
  // One save at a time: Enter saves, and so does the blur that may follow it.
  const [saving, setSaving] = useState(false);
  const commit = () => {
    if (saving) return;
    const next = draft.trim();
    if (!next || next === bookmark.name) {
      setEditing(false);
      return;
    }
    setSaving(true);
    void onRename(bookmark, next).then((saved) => {
      setSaving(false);
      if (saved) setEditing(false);
    });
  };
  if (editing)
    return (
      <div className="py-1 pl-2">
        <TextField
          label={t("bookmarkName")}
          hideLabel
          autoFocus
          value={draft}
          readOnly={saving}
          maxLength={120}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            // Keys typed into the name must not turn the page.
            event.stopPropagation();
            if (event.key === "Enter") commit();
            if (event.key === "Escape") {
              setDraft(bookmark.name);
              setEditing(false);
            }
          }}
        />
      </div>
    );
  return (
    <div className="group relative rounded-control transition-colors hover:bg-fg/5">
      {/* oxlint-disable-next-line react/forbid-elements -- bookmark list row that navigates to its place */}
      <button
        type="button"
        onClick={() => onOpen(bookmark)}
        className="flex w-full min-w-0 gap-3 rounded-control px-2 py-2 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg"
      >
        <BookmarkSimple size={14} weight="fill" aria-hidden="true" className="mt-[3px] shrink-0 text-fg-subtle" />
        <div className="min-w-0 flex-1 font-sans">
          <p className="line-clamp-2 text-[13px] leading-relaxed text-fg">{bookmark.name}</p>
          <p className="mt-1 text-[11px] text-fg-subtle">
            {formatDate(new Date(bookmark.createdAt), { month: "short", day: "numeric" })}
          </p>
        </div>
      </button>
      <DropdownMenu
        // Like the notes' delete control: on the date line's right end, shown
        // on hover or focus for a mouse and always for touch. An open menu
        // stays whole when the pointer leaves the row for it: it lies over the next.
        className="absolute right-1 bottom-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100 pointer-coarse:opacity-100"
        triggerLabel={t("bookmarkActions", { name: bookmark.name })}
        align="right"
        trigger={
          <span className={cn(iconButtonClassName({ size: "sm" }), "text-fg-subtle")}>
            <DotsThree size={16} weight="bold" aria-hidden="true" />
          </span>
        }
        items={[
          {
            label: t("renameBookmark"),
            onClick: () => {
              setDraft(bookmark.name);
              setEditing(true);
            },
          },
          { label: t("deleteBookmark"), destructive: true, onClick: () => onRemove(bookmark) },
        ]}
      />
    </div>
  );
}
