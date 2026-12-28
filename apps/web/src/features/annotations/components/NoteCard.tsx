import { quotePassage } from "../lib/quote-passage";
import { useEffect, useRef, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { PencilSimple, Trash } from "@phosphor-icons/react";
import { Button, IconButton, Kbd, TextArea } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { formatDate, useTranslation } from "@/i18n";
import type { Note } from "../lib/annotation-types";

/**
 * Something the reader said about the passage to talk it over, with the
 * answer: a note on the passage like any other, which the card shows in its
 * thread. The conversation renders it (`body`); the card dates it and offers
 * its deletion, once there is an answer to delete.
 */
export type NoteCardExchange = {
  id: string;
  askedAt: string;
  body: ReactNode;
  onDelete?: () => void;
};

/** Talking the passage over from the card: what is written goes to the conversation instead of being kept as a note. */
export type NoteCardTalk = {
  onTalk: () => void;
  disabled: boolean;
  /** The answer is being written here: the way to stop it takes the place of sending more. */
  onStop?: () => void;
  /** Why nothing can be sent for now. */
  hint?: string;
};

export type NoteCardProps = {
  /** The passage's notes, oldest first — a dated thread the draft adds to. */
  notes: Note[];
  /** What was talked over about the passage, shown in the thread by when it was said. */
  exchanges?: readonly NoteCardExchange[];
  /** Without it the card only takes notes. */
  talk?: NoteCardTalk;
  /** Words of an answer the draft replies to, above the field. */
  quote?: ReactNode;
  /** The thread's scrolling list. */
  threadRef?: Ref<HTMLUListElement>;
  /** What stopped the conversation from being read or kept, under the thread. */
  threadNotice?: ReactNode;
  /** Laid over the whole card: the menus on the answers' words. */
  overlay?: ReactNode;
  /** The note being edited in place; null when the draft is a new note. */
  editingId: string | null;
  text: string;
  onTextChange: (text: string) => void;
  /** Edit one of the notes (null: back to writing a new one). */
  onEdit: (note: Note | null) => void;
  onDelete: (note: Note) => void;
  /** Save and close. Escape and the shortcut do the same: closing is saving. */
  onDone: () => void;
  isSaving?: boolean;
  /** Controls for the passage above its notes. Part of the card: its keys work from them too. */
  lead?: ReactNode;
  /** The passage itself, for a surface that covers it (the phone sheet). */
  passage?: string;
  /** Keys of the save-and-close shortcut, e.g. `["⌘", "Enter"]`; null where there is no keyboard to press them on. */
  doneShortcut: string[] | null;
  /**
   * The draft cannot be saved for now (its book was removed while it was
   * written): the card says so and keeps the text, closing does not save,
   * and discarding it is the way out.
   */
  held?: { onDiscard: () => void } | null;
  /** Bumped to put the caret back in the field (something tried to leave a held draft). */
  focusRequest?: number;
  className?: string;
};

/** A month-day stamp with the time; the year only when it is not this one. */
function stamp(iso: string, now: number): string {
  const date = new Date(iso);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return formatDate(date, {
    ...(sameYear ? {} : { year: "numeric" }),
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Edited later than written — a minute's grace covers the first save's own round trip. */
const wasEdited = (note: Note) => Date.parse(note.updatedAt) - Date.parse(note.createdAt) > 60_000;

/**
 * Notes on one passage, as a card beside it: the notes already written, each
 * dated, and a field to add another — or one of them opened for editing in
 * its place. No title, no Save: closing the card (Done, the shortcut, Escape,
 * or anything that dismisses it) saves what was written. An emptied note is
 * not deleted; Delete does that.
 *
 * What is written can be talked over instead (`talk`): it goes to the book's
 * conversation, and the answer comes into the thread.
 *
 * Purely presentational: the reader owns the draft, the saves, the
 * conversation, and where the card sits.
 */
export function NoteCard({
  notes,
  exchanges = [],
  talk,
  quote,
  threadRef,
  threadNotice,
  overlay,
  editingId,
  text,
  onTextChange,
  onEdit,
  onDelete,
  onDone,
  isSaving = false,
  lead,
  passage,
  doneShortcut,
  held = null,
  focusRequest = 0,
  className,
}: NoteCardProps) {
  const { t } = useTranslation("ai");
  const fieldRef = useRef<HTMLTextAreaElement | null>(null);
  const now = Date.now();
  // Notes and questions are one thread, by when each was written.
  const thread = [
    ...notes.map((note) => ({ kind: "note" as const, at: note.createdAt, note })),
    ...exchanges.map((exchange) => ({ kind: "exchange" as const, at: exchange.askedAt, exchange })),
  ].sort((a, b) => a.at.localeCompare(b.at));

  // The field takes focus whenever the draft moves (opening, editing another
  // note), with the caret after the text so writing continues it.
  useEffect(() => {
    const field = fieldRef.current;
    if (!field) return;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }, [editingId, focusRequest]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // Never act on a key that is still composing (an IME candidate).
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" || (event.key === "Enter" && (event.metaKey || event.ctrlKey))) {
      event.preventDefault();
      // The card handles its own Escape: the reader beneath must not also act on it.
      event.stopPropagation();
      onDone();
    }
  };

  const field = (
    <TextArea
      ref={fieldRef}
      label={t("note.bodyLabel")}
      hideLabel
      variant="plain"
      size="sm"
      rows={3}
      value={text}
      onChange={(event) => onTextChange(event.target.value)}
      placeholder={thread.length > 0 ? t("note.placeholderMore") : t("note.placeholder")}
      helperText={held ? t("note.held") : undefined}
    />
  );

  return (
    <div
      role="group"
      aria-label={t("note.cardLabel")}
      onKeyDown={onKeyDown}
      className={cn("relative flex flex-col font-sans", className)}
    >
      {lead}
      {passage && (
        <p className="mb-3 line-clamp-2 border-l-2 border-border-strong pl-2.5 text-[13px] leading-relaxed text-fg-muted">
          {quotePassage(passage)}
        </p>
      )}
      {thread.length > 0 && (
        <ul
          ref={threadRef}
          className={cn(
            "-mx-1 mb-2 flex flex-col gap-1 overflow-y-auto",
            // Answers run longer than notes; the thread takes more room for them.
            exchanges.length > 0 ? "max-h-[min(24rem,50vh)]" : "max-h-56",
          )}
        >
          {thread.map((item) => {
            if (item.kind === "exchange") {
              const { exchange } = item;
              return (
                <li
                  key={`exchange:${exchange.id}`}
                  data-exchange={exchange.id}
                  className="group rounded-control px-1 py-1 contain-layout hover:bg-fg/5"
                >
                  <div className="flex h-6 items-center justify-between gap-2">
                    <p className="text-[11px] text-fg-subtle">{stamp(exchange.askedAt, now)}</p>
                    {exchange.onDelete && (
                      <div className="flex opacity-0 group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
                        <IconButton
                          size="sm"
                          label={t("note.deleteExchange")}
                          onClick={exchange.onDelete}
                          className="text-fg-subtle hover:text-danger"
                          icon={<Trash size={13} />}
                        />
                      </div>
                    )}
                  </div>
                  {exchange.body}
                </li>
              );
            }
            const { note } = item;
            return note.id === editingId ? (
              <li key={note.id} className="px-1 py-1">
                <p className="mb-1 text-[11px] text-fg-subtle">{stamp(note.createdAt, now)}</p>
                {field}
              </li>
            ) : (
              <li key={note.id} className="group rounded-control px-1 py-1 contain-layout hover:bg-fg/5">
                <div className="flex h-6 items-center justify-between gap-2">
                  <p className="text-[11px] text-fg-subtle">
                    {stamp(note.createdAt, now)}
                    {wasEdited(note) && ` · ${t("note.edited")}`}
                  </p>
                  {/* On the date line's right end, shown on hover or focus for a
                      mouse and always for touch: the note keeps its full width. */}
                  <div className="flex opacity-0 group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
                    <IconButton
                      size="sm"
                      label={t("note.editNote")}
                      onClick={() => onEdit(note)}
                      className="text-fg-subtle hover:text-fg"
                      icon={<PencilSimple size={13} />}
                    />
                    <IconButton
                      size="sm"
                      label={t("note.deleteNote")}
                      onClick={() => onDelete(note)}
                      className="text-fg-subtle hover:text-danger"
                      icon={<Trash size={13} />}
                    />
                  </div>
                </div>
                <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-fg">{note.content}</p>
              </li>
            );
          })}
        </ul>
      )}
      {threadNotice}
      {editingId === null ? (
        // Under a thread, a hairline sets the new note apart from the written ones.
        <div className={cn(thread.length > 0 && "border-t border-border pt-2")}>
          {quote && <div className="mb-2">{quote}</div>}
          {field}
        </div>
      ) : (
        <Button variant="ghost" size="sm" className="self-start" onClick={() => onEdit(null)}>
          {t("note.addAnother")}
        </Button>
      )}
      {talk?.hint && editingId === null && <p className="mt-1 text-[11px] text-fg-subtle">{talk.hint}</p>}
      {held ? (
        // Nothing saves until the book is kept: the way out is to let the text go, on purpose.
        <div className="mt-2 flex items-center justify-end gap-1">
          <Button variant="ghost" size="sm" onClick={held.onDiscard}>
            {t("note.discard")}
          </Button>
        </div>
      ) : (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          {doneShortcut && (
            <span className="flex items-center gap-1 whitespace-nowrap text-[11px] text-fg-subtle">
              {doneShortcut.map((key) => (
                <Kbd key={key}>{key}</Kbd>
              ))}
              <span className="ml-0.5">{t("note.doneHint")}</span>
            </span>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {/* A note opened for editing is edited; talking starts from new words. */}
            {talk &&
              editingId === null &&
              (talk.onStop ? (
                <Button variant="ghost" size="sm" onClick={talk.onStop}>
                  {t("chat.stopGenerating")}
                </Button>
              ) : (
                <Button variant="ghost" size="sm" onClick={talk.onTalk} disabled={talk.disabled || isSaving}>
                  {t("note.talk")}
                </Button>
              ))}
            {/* Quiet: closing the card any way saves, so Done is one way among several, not a commit. */}
            <Button variant="ghost" size="sm" onClick={onDone} disabled={isSaving} aria-busy={isSaving}>
              {t("note.done")}
            </Button>
          </div>
        </div>
      )}
      {overlay}
    </div>
  );
}
