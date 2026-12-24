import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { composerKeySends } from "../lib/composer-keys";
import { useTextareaAutoGrow } from "../hooks/useTextareaAutoGrow";

const MAX_HEIGHT = 320;

/**
 * A sent question opened again for editing, in the place it was sent from. It
 * keeps the composer's keys — Enter sends, Shift+Enter and the Enter that
 * confirms an IME candidate write on — and Escape puts the question back as it
 * was. Sending answers the edited question afresh (`onSubmit`); a refused
 * send (the conversation became busy) keeps the draft open.
 */
export function ChatMessageEditor({
  initialText,
  allowEmpty = false,
  onSubmit,
  onCancel,
}: {
  initialText: string;
  /** The turn carries attachments, so it may be sent without text. */
  allowEmpty?: boolean;
  onSubmit: (text: string) => boolean;
  onCancel: () => void;
}) {
  const { t } = useTranslation("ai");
  const [value, setValue] = useState(initialText);
  const fieldRef = useRef<HTMLTextAreaElement | null>(null);
  const composingRef = useRef(false);
  useTextareaAutoGrow(fieldRef, value, MAX_HEIGHT);

  // Opening puts the caret after the text, so writing continues the question.
  useEffect(() => {
    const field = fieldRef.current;
    if (!field) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
  }, []);

  const canSend = allowEmpty || value.trim().length > 0;

  function submit() {
    if (canSend) onSubmit(value);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Escape" && !event.nativeEvent.isComposing && !composingRef.current) {
      event.preventDefault();
      // The editor handles its own Escape: the panel around it must not also
      // close on it.
      event.stopPropagation();
      onCancel();
      return;
    }
    const press = {
      key: event.key,
      shiftKey: event.shiftKey,
      keyCode: event.keyCode,
      isComposing: event.nativeEvent.isComposing,
    };
    if (!composerKeySends(press, composingRef.current)) return;
    event.preventDefault();
    submit();
  }

  return (
    <div className="flex w-full flex-col gap-2 rounded-surface bg-fill-strong px-3 py-2">
      {/* oxlint-disable-next-line react/forbid-elements -- the composer's auto-growing chat field, set in the content type like the question it edits */}
      <textarea
        ref={fieldRef}
        rows={1}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={handleKeyDown}
        // Enter sends, and a phone's keyboard says so on the key.
        enterKeyHint="send"
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onCompositionEnd={() => {
          composingRef.current = false;
        }}
        aria-label={t("chat.message.editLabel")}
        className="ra-content-type block max-h-80 min-h-8 w-full resize-none bg-transparent text-fg outline-none"
      />
      <div className="flex justify-end gap-1.5">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {t("chat.message.cancelEdit")}
        </Button>
        <Button size="sm" onClick={submit} disabled={!canSend}>
          {t("chat.message.sendEdit")}
        </Button>
      </div>
    </div>
  );
}
