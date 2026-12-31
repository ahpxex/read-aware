import { useEffect } from "react";
import { inNotices, Sheet } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "@/i18n";
import { NoteCard, type Highlight, type NoteCardProps } from "@/features/annotations";
import { usePassageTalk } from "@/features/ai";
import { useScreenKeyboard } from "@/features/navigation";
import { useAnchoredMenuPosition } from "@/features/selection";
import type { SelectionOverlayRect } from "@/features/selection";
import type { ActionTarget, MarkChange } from "../lib/reader-types";
import { ReaderPassageMarks } from "./ReaderPassageMarks";

type PassageNotesProps = Pick<
  NoteCardProps,
  | "notes"
  | "editingId"
  | "text"
  | "onTextChange"
  | "onEdit"
  | "onDelete"
  | "onDone"
  | "isSaving"
  | "doneShortcut"
  | "held"
  | "focusRequest"
> & {
  /** The passage the notes are on; null while no card is open. */
  target: Pick<ActionTarget, "text" | "cfiRange" | "chapterHref"> | null;
  /** The passage's mark controls; null where the passage cannot be marked (no anchor). */
  marks: {
    mark: Highlight | null;
    onMark: (change: MarkChange) => void;
    onRemove: () => void;
  } | null;
  /** Show the book's chat with the passage in it, which explains how to connect an AI. */
  onOpenChat: () => void;
};

type ReaderNoteCardProps = PassageNotesProps & {
  open: boolean;
  /** The passage's rect in reader-root coordinates; null centers the card. */
  anchorRect: SelectionOverlayRect | null;
  /** Phone layout: the card rises as a sheet, which covers the page, so it quotes the passage. */
  phone: boolean;
};

/**
 * Everything about one passage: its mark, its notes and what was said about it
 * in the book's conversation, with a field whose words are kept as a note or
 * talked over. Mounted while the card is open: it follows the conversation.
 */
function PassageNotes({
  target,
  marks,
  onOpenChat,
  quotePassage,
  focusRequest = 0,
  ...card
}: PassageNotesProps & { quotePassage: boolean }) {
  const { focusRequests, ...talk } = usePassageTalk({
    passage: target && { text: target.text, cfiRange: target.cfiRange, chapterHref: target.chapterHref },
    text: card.text,
    // A removed book's conversation takes nothing new until the book is kept.
    held: Boolean(card.held),
    onSent: () => card.onTextChange(""),
    onUnconfigured: onOpenChat,
  });
  return (
    <NoteCard
      {...card}
      {...talk}
      focusRequest={focusRequest + focusRequests}
      // The passage's mark sits above its notes: one card for everything on these words.
      lead={marks && <ReaderPassageMarks {...marks} className="mb-2 border-b border-border pb-2" />}
      passage={quotePassage ? target?.text : undefined}
    />
  );
}

/**
 * Where the reader shows a passage's note card. On a wide screen it sits
 * beside the passage, below it when there is room, and leaves the page
 * undimmed so the text around it stays readable; a press anywhere outside it
 * saves and closes it (a tap on the page is handled by the reader, which owns
 * the book's frames). On a phone it is a sheet from the bottom edge.
 */
export function ReaderNoteCard({ open, anchorRect, phone, ...notes }: ReaderNoteCardProps) {
  const { t } = useTranslation("ai");
  const { containerRef, menuRef, position } = useAnchoredMenuPosition(anchorRect, { prefer: "below" });
  const { onDone } = notes;
  // On a tablet the keyboard the card brings up lays the page out again, and may
  // take the passage off it: the card quotes the words for as long.
  const keyboardOpen = useScreenKeyboard();

  // Pressing outside the card — the reader's own chrome, say — closes it, saving.
  useEffect(() => {
    if (!open || phone) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && menuRef.current?.contains(target)) return;
      // A dialog over the app asks about something in the card: a link in an
      // answer, or the first words sent to an AI service.
      if (target instanceof Element && target.closest("[aria-modal=true]")) return;
      // A notice about the card's own passage: its mark taken off, with the way back.
      if (target instanceof Element && inNotices(target)) return;
      onDone();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [menuRef, onDone, open, phone]);

  if (phone) {
    return (
      // Above the reader's chrome (z-50), whose own sheets cover what floats over
      // the page too: the way back after a jump lay across the note's field once
      // the keyboard had taken the bottom of the page.
      <div className="pointer-events-none fixed inset-0 z-[60]">
        <Sheet
          active={open ? "note" : null}
          onClose={onDone}
          render={() => ({
            title: t("note.cardLabel"),
            body: (
              <div className="overflow-y-auto px-4 pt-1 pb-4">
                <PassageNotes {...notes} quotePassage />
              </div>
            ),
          })}
        />
      </div>
    );
  }

  if (!open) return null;
  return (
    <div ref={containerRef} className="pointer-events-none absolute inset-0 z-30 overflow-hidden">
      <div
        ref={menuRef}
        className={cn(
          "ra-motion-overlay-pop pointer-events-auto absolute w-[22rem] max-w-[calc(100%-1.25rem)] rounded-surface border border-border bg-[var(--ra-main-surface-color)] p-3 shadow-[0_8px_28px_-10px_rgba(28,25,23,0.35)]",
          // Without a passage rect (a keyboard shortcut in guided reading), the card centers.
          !anchorRect && "top-1/4 left-1/2 -translate-x-1/2",
        )}
        style={anchorRect ? position : undefined}
      >
        <PassageNotes {...notes} quotePassage={keyboardOpen} />
      </div>
    </div>
  );
}
