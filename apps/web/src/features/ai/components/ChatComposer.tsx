import { forwardRef, useImperativeHandle, useRef, type KeyboardEvent } from "react";
import { ArrowUp, Stop, ImageSquare } from "@phosphor-icons/react";
import { IconButton } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "@/i18n";
import { chatColumnClassName } from "../lib/chat-column";
import type { ChatAttachment } from "../lib/chat-types";
import { composerDraftAttachments, composerDraftSends, type ComposerTarget } from "../lib/composer-draft";
import { composerKeySends } from "../lib/composer-keys";
import { useChatImages } from "../hooks/useChatImages";
import { useComposerDraft } from "../hooks/useComposerDraft";
import { useTextareaAutoGrow } from "../hooks/useTextareaAutoGrow";
import { ChatImageAttachment } from "./ChatImageAttachment";
import { AttachmentChip } from "./AttachmentChip";
import { useReaderFocusTarget } from "@/features/reader/hooks/useReaderFocusTarget";
import type { DomainActor } from "@/platform/domain-actor";
import { focusWithReadingSource } from "@/features/reader/lib/reading-document-input";

export type ChatComposerHandle = {
  focus: (origin?: DomainActor) => void;
  /** Whether it is drawn: a composer in a panel still hidden (`visibility: hidden`) refuses the caret. */
  shown: () => boolean;
  adoptDraft: (text: string) => boolean;
};

type ChatComposerProps = {
  /** What the composer writes into; its draft is the one shown. */
  target: ComposerTarget;
  /** What an empty field says while the draft carries nothing. */
  placeholder?: string;
  readerBookId?: string;
  isStreaming: boolean;
  disabled?: boolean;
  /** Send the draft: its text, then the passage, quote and images it carries. False keeps the draft. */
  onSend: (text: string, attachments: ChatAttachment[]) => boolean | void;
  onStop: () => void;
};

const MAX_HEIGHT = 160;

/**
 * The message input: an auto-growing textarea, the pending passage chip, and a
 * send/stop control. Enter sends; Shift+Enter inserts a newline. A turn can be
 * sent with just an attached passage and no typed text. The passage chip stays
 * after sending: what is asked next follows up on the same passage, until the
 * reader removes it or picks another. Words of a reply it answers to go with
 * the one message.
 *
 * What it holds is the target conversation's draft (`useComposerDraft`), not
 * its own state: moving to another thread or book shows that conversation's
 * draft and leaves this one's in place for the reader's return.
 */
export const ChatComposer = forwardRef<ChatComposerHandle, ChatComposerProps>(function ChatComposer(
  { target, placeholder, isStreaming, disabled = false, onSend, onStop, readerBookId },
  ref,
) {
  const { t } = useTranslation("ai");
  const { draft, setText, removePassage, removeQuote, removeImage, sent, adopt } = useComposerDraft(target);
  const imageInput = useChatImages(target);
  const fileRef = useRef<HTMLInputElement>(null);
  const value = draft.text;
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  useReaderFocusTarget(readerBookId, "chat", textareaRef);
  const composingRef = useRef(false);

  // preventScroll: focusing while the panel is still sliding in (translated
  // off-screen) would otherwise scroll it into view and drift the whole overlay.
  useImperativeHandle(
    ref,
    () => ({
      focus: (origin) => {
        if (textareaRef.current) focusWithReadingSource(textareaRef.current, origin);
      },
      shown: () => {
        const field = textareaRef.current;
        return !!field && field.ownerDocument.defaultView?.getComputedStyle(field).visibility === "visible";
      },
      adoptDraft: (text) => {
        if (!adopt(text)) return false;
        if (textareaRef.current) focusWithReadingSource(textareaRef.current, "user");
        return true;
      },
    }),
    [adopt],
  );

  useTextareaAutoGrow(textareaRef, value, MAX_HEIGHT);

  const canSend = composerDraftSends(draft) && !isStreaming && !disabled && !imageInput.loading;

  function submit() {
    if (!canSend) return;
    if (onSend(value, composerDraftAttachments(draft)) === false) return;
    sent();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter sends; Shift+Enter, and the Enter that confirms an IME candidate,
    // reach the textarea untouched.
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
    // The border-t spans the full surface width; the inner wrapper caps the
    // content to the same measure as the transcript column (no-op in the
    // reader panel, centers the composer on the wide Context page).
    // The composer always sits at the very bottom of its surface (Context
    // page and reader chat sheet alike), so it pads itself clear of the
    // home indicator; --ra-safe-bottom is zero on desktop.
    <div className="shrink-0 border-t border-border pt-3 pb-[calc(0.75rem+var(--ra-safe-bottom))]">
      <div className={chatColumnClassName(target.kind)}>
        {draft.images.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2">
            {draft.images.map((attachment, index) => (
              <ChatImageAttachment
                key={`${attachment.cacheKey}-${index}`}
                attachment={attachment}
                onRemove={() => removeImage(index)}
              />
            ))}
          </div>
        )}
        {draft.passage && <AttachmentChip attachment={draft.passage} onRemove={removePassage} className="mb-2" />}
        {draft.quote && <AttachmentChip attachment={draft.quote} onRemove={removeQuote} className="mb-2" />}
        {/* Fully bare — no frame at rest or on focus. The textarea spans the full
              width so its overflow scrollbar sits at the outer right edge instead
              of wedged between the text and an inline button; the send button is
              overlaid at the bottom-right, kept clear of the scrollbar. On touch
              the scrollbar takes no room, and the icon ends where the page does. */}
        <div className="relative">
          {/* oxlint-disable-next-line react/forbid-elements -- hidden native file picker for image attachments */}
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
            multiple
            hidden
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              event.target.value = "";
              if (files.length) void imageInput.add(files);
            }}
          />
          {/* oxlint-disable-next-line react/forbid-elements -- auto-growing composer with image paste and an overlaid send button */}
          <textarea
            ref={textareaRef}
            rows={1}
            value={value}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={handleKeyDown}
            // Enter sends, and a phone's keyboard says so on the key.
            enterKeyHint="send"
            onPaste={(event) => {
              if (isStreaming || disabled || imageInput.loading) return;
              const files = Array.from(event.clipboardData.files).filter((file) => file.type.startsWith("image/"));
              if (files.length) {
                event.preventDefault();
                void imageInput.add(files);
              }
            }}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
            aria-label={t("chat.messageLabel")}
            placeholder={
              draft.quote
                ? t("chat.placeholderWithQuote")
                : draft.passage
                  ? t(draft.passageAsked ? "chat.placeholderFollowUp" : "chat.placeholderWithPassage")
                  : (placeholder ?? t(target.kind === "global" ? "chat.globalPlaceholder" : "chat.placeholder"))
            }
            // Sized with the transcript: what you type should read the same
            // as what comes back.
            className="ra-content-type block max-h-40 min-h-8 w-full resize-none bg-transparent py-1 pr-16 text-fg pointer-coarse:pr-22 outline-none placeholder:text-fg-subtle"
          />
          <IconButton
            label={t("chat.attachImage")}
            size="sm"
            icon={<ImageSquare size={16} />}
            disabled={disabled || isStreaming || imageInput.loading}
            onClick={() => fileRef.current?.click()}
            className="absolute right-9 bottom-1 text-fg-muted pointer-coarse:right-9.5"
          />
          {isStreaming ? (
            <IconButton
              label={t("chat.stopGenerating")}
              size="sm"
              onClick={onStop}
              className="absolute bottom-1 right-1 pointer-coarse:-right-1.5 rounded-control text-fg-muted hover:bg-fg/5 hover:text-fg"
              icon={<Stop size={15} weight="fill" aria-hidden="true" />}
            />
          ) : (
            <IconButton
              label={t("chat.send")}
              size="sm"
              onClick={submit}
              disabled={!canSend}
              className={cn(
                "absolute bottom-1 right-1 pointer-coarse:-right-1.5 rounded-control transition-colors disabled:pointer-events-none",
                canSend ? "text-fg hover:bg-fg/5" : "text-fg-subtle",
              )}
              icon={<ArrowUp size={15} weight="bold" aria-hidden="true" />}
            />
          )}
        </div>
      </div>
    </div>
  );
});
