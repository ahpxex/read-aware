import { forwardRef, useImperativeHandle, useRef, type KeyboardEvent } from "react";
import { ArrowUp, Plus, Stop } from "@phosphor-icons/react";
import { IconButton, Tooltip } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import type { SavedQuestion } from "@/domain/saved-questions";
import { MenuOverflow } from "@/features/menus";
import { useTranslation } from "@/i18n";
import { isMobileOS } from "@/platform/environment";
import { chatColumnClassName } from "../lib/chat-column";
import type { ChatAttachment } from "../lib/chat-types";
import { composerDraftAttachments, composerDraftSends, type ComposerTarget } from "../lib/composer-draft";
import { composerKeySends } from "../lib/composer-keys";
import { useChatImages } from "../hooks/useChatImages";
import { useComposerAction } from "../hooks/useComposerAction";
import { useComposerDraft } from "../hooks/useComposerDraft";
import { useComposerField } from "../hooks/useComposerField";
import { useComposerItems } from "../hooks/useComposerItems";
import { ChatImageAttachment } from "./ChatImageAttachment";
import { ComposerAttachment } from "./ComposerAttachment";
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
/** A finger needs more than the 28px a pointer does. */
const BUTTON = "pointer-coarse:h-9 pointer-coarse:w-9";

/**
 * The message input: one plate that holds everything the next message is made
 * of. What it is about comes first (a passage, words of a reply, images), then
 * the field between what can be added to it and sending it. What can be added,
 * the saved questions and what plugins offer among it, stands where the reader put it
 * (`useComposerItems`). Enter sends; Shift+Enter inserts a newline. A turn can
 * be sent with just an attached passage and no typed text. The passage stays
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
  const { draft, setText, removePassage, removeQuote, removeImage, sent, asked, adopt, add } = useComposerDraft(target);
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

  const busy = isStreaming || disabled || imageInput.loading;
  const canSend = composerDraftSends(draft) && !busy;

  function submit() {
    if (!canSend) return;
    if (onSend(value, composerDraftAttachments(draft)) === false) return;
    sent();
  }

  /** Asks a saved question at once, about what the draft carries; words being typed stay for the next message. */
  function ask(question: SavedQuestion) {
    if (busy || onSend(question.text, composerDraftAttachments(draft)) === false) return;
    asked();
    // The row pressed has gone; on a phone the caret would bring the keyboard up over the answer.
    if (!isMobileOS()) textareaRef.current?.focus({ preventScroll: true });
  }

  const choose = useComposerAction(target, draft, (words) => {
    add(words);
    // Once what it opened has closed, and given the caret back to the button that led there.
    requestAnimationFrame(() => {
      const field = textareaRef.current;
      field?.focus({ preventScroll: true });
      field?.setSelectionRange(field.value.length, field.value.length);
    });
  });
  const items = useComposerItems(target.kind, {
    disabled: busy,
    attachImage: () => fileRef.current?.click(),
    ask,
    choose,
  });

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

  // Too many buttons beside the field leave it no room for words.
  const crowded = items.beside.length + (items.inMenu.length > 0 ? 1 : 0) > 3;
  const rowRef = useComposerField(textareaRef, { value, maxHeight: MAX_HEIGHT, stacked: crowded });

  return (
    // The composer always sits at the very bottom of its surface (Agent page
    // and reader chat sheet alike), so it pads itself clear of the home
    // indicator; --ra-safe-bottom is zero on desktop. The inner wrapper caps it
    // to the same measure as the transcript column.
    // The plate floats: it lies over the last 12px of what is above it, so
    // words scroll away under it. What stands above keeps that much more room
    // at its end.
    <div className="relative -mt-3 shrink-0 pb-[calc(0.75rem+var(--ra-safe-bottom))]">
      <div className={chatColumnClassName(target.kind)}>
        <div className="flex flex-col gap-1.5 rounded-surface border border-border bg-plate p-1.75 shadow-[0_1px_3px_rgba(28,25,23,0.08),0_4px_24px_rgba(28,25,23,0.12)] transition-colors focus-within:border-border-strong">
          {draft.passage && <ComposerAttachment attachment={draft.passage} onRemove={removePassage} />}
          {draft.quote && <ComposerAttachment attachment={draft.quote} onRemove={removeQuote} />}
          {draft.images.length > 0 && (
            <div className="flex flex-wrap gap-2.5 p-1">
              {draft.images.map((attachment, index) => (
                <ChatImageAttachment
                  key={`${attachment.cacheKey}-${index}`}
                  attachment={attachment}
                  onRemove={() => removeImage(index)}
                  small
                />
              ))}
            </div>
          )}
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
          {/* The field between the buttons, or over them (`data-stacked`). It comes first either way: it is where
              one starts, and what goes with the words, then sending them, is the next Tab. */}
          <div
            ref={rowRef}
            className="group/row grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-1.5 pointer-coarse:gap-2"
          >
            {/* oxlint-disable-next-line react/forbid-elements -- auto-growing composer with image paste, on the plate it shares with its buttons */}
            <textarea
              ref={textareaRef}
              rows={1}
              value={value}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={handleKeyDown}
              // Enter sends, and a phone's keyboard says so on the key.
              enterKeyHint="send"
              onPaste={(event) => {
                if (busy) return;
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
              className="ra-content-type col-start-2 row-start-1 block max-h-40 min-h-7 w-full resize-none bg-transparent px-1 py-0.5 text-fg outline-none placeholder:truncate placeholder:text-fg-subtle group-data-stacked/row:col-span-full pointer-coarse:min-h-9 pointer-coarse:py-1.5"
            />
            <div className="col-start-1 row-start-1 flex flex-wrap items-center gap-0.5 group-data-stacked/row:col-end-3 group-data-stacked/row:row-start-2 empty:hidden pointer-coarse:gap-2">
              {items.inMenu.length > 0 && (
                <MenuOverflow
                  entries={items.inMenu}
                  moreGroups={[items.manage]}
                  align="left"
                  trigger={{
                    label: t("chat.add"),
                    icon: <Plus size={16} aria-hidden="true" />,
                    className: "h-7 w-7 pointer-coarse:h-9 pointer-coarse:w-9",
                  }}
                />
              )}
              {items.beside.map((item) => (
                <Tooltip key={item.id} content={item.label} side="top" align="start">
                  <IconButton
                    label={item.label}
                    size="sm"
                    icon={item.icon}
                    disabled={item.disabled}
                    aria-pressed={item.checked}
                    onClick={item.run}
                    className={cn(BUTTON, "hover:bg-fg/5")}
                  />
                </Tooltip>
              ))}
            </div>
            <div className="col-start-3 row-start-1 flex items-center group-data-stacked/row:row-start-2">
              {isStreaming ? (
                <IconButton
                  label={t("chat.stopGenerating")}
                  size="sm"
                  tone="solid"
                  onClick={onStop}
                  className={BUTTON}
                  icon={<Stop size={12} weight="fill" aria-hidden="true" />}
                />
              ) : (
                <IconButton
                  label={t("chat.send")}
                  size="sm"
                  tone="solid"
                  onClick={submit}
                  disabled={!canSend}
                  className={BUTTON}
                  icon={<ArrowUp size={15} weight="bold" aria-hidden="true" />}
                />
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
});
