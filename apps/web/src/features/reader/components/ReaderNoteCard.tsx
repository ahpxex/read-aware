import { useEffect, useMemo } from "react";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "@/i18n";
import { NoteCard, type Highlight, type NoteCardExchange, type NoteCardProps } from "@/features/annotations";
import { NoteExchange } from "@/features/ai";
import type { PassageQuestions } from "../hooks/usePassageQuestions";
import { useScreenKeyboard } from "@/features/navigation";
import { useAnchoredMenuPosition } from "@/features/selection";
import type { SelectionOverlayRect } from "@/features/selection";
import { ReaderPassageMarks } from "./ReaderPassageMarks";
import { ReaderSheet } from "./ReaderSheet";

type ReaderNoteCardProps = Omit<NoteCardProps, "passage" | "className" | "exchanges" | "lead"> & {
  /** The questions asked about the passage: they join its notes in the card's thread. */
  questions?: PassageQuestions;
  open: boolean;
  /** The passage's rect in reader-root coordinates; null centers the card. */
  anchorRect: SelectionOverlayRect | null;
  passage: string;
  /** Phone layout: the card rises as a sheet, which covers the page, so it quotes the passage. */
  phone: boolean;
  /** The passage's mark controls; null where the passage cannot be marked (no anchor). */
  marks: {
    mark: Highlight | null;
    defaultColor: Highlight["color"];
    onMark: (style: NonNullable<Highlight["style"]>, color: Highlight["color"]) => void;
    onRemove: () => void;
  } | null;
};

/**
 * Where the reader shows a passage's note card. On a wide screen it sits
 * beside the passage, below it when there is room, and leaves the page
 * undimmed so the text around it stays readable; a press anywhere outside it
 * saves and closes it (a tap on the page is handled by the reader, which owns
 * the book's frames). On a phone it is a sheet from the bottom edge.
 */
const NO_QUESTIONS: PassageQuestions = { exchanges: [], marks: new Map(), remove: () => {} };

export function ReaderNoteCard({
  open,
  anchorRect,
  passage,
  phone,
  marks,
  questions = NO_QUESTIONS,
  ...rest
}: ReaderNoteCardProps) {
  const { t } = useTranslation("ai");
  const { exchanges: asked, marks: answerMarks, remove } = questions;
  const exchanges = useMemo(
    (): NoteCardExchange[] =>
      asked.map((exchange) => ({
        id: exchange.question.id,
        askedAt: exchange.question.createdAt,
        body: <NoteExchange exchange={exchange} marks={answerMarks} />,
        onDelete: () => remove(exchange),
      })),
    [asked, answerMarks, remove],
  );
  // The passage's mark sits above its notes: one card for everything on these words.
  const lead = marks && <ReaderPassageMarks {...marks} className="mb-2 border-b border-border pb-2" />;
  const card = { ...rest, exchanges, lead };
  const { containerRef, menuRef, position } = useAnchoredMenuPosition(anchorRect, { prefer: "below" });
  const { onDone } = card;
  // On a tablet the keyboard the card brings up lays the page out again, and may
  // take the passage off it: the card quotes the words for as long.
  const keyboardOpen = useScreenKeyboard();

  // Pressing outside the card — the reader's own chrome, say — closes it, saving.
  useEffect(() => {
    if (!open || phone) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && menuRef.current?.contains(target)) return;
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
        <ReaderSheet
          active={open ? "note" : null}
          onClose={onDone}
          render={() => ({
            title: t("note.cardLabel"),
            body: (
              <div className="overflow-y-auto px-4 pt-1 pb-4">
                <NoteCard {...card} passage={passage} />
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
        <NoteCard {...card} passage={keyboardOpen ? passage : undefined} />
      </div>
    </div>
  );
}
