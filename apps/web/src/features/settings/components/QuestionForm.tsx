import { Button, TextArea, TextField } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { SAVED_QUESTION_LIMITS } from "@/domain/saved-questions";
import { useQuestionEditor, type QuestionDraft } from "../hooks/useQuestionEditor";

/** One saved question open where it stands in the list: a new one being written, or one being changed or deleted. */
export function QuestionForm({ initial, onClose }: { initial: QuestionDraft; onClose: () => void }) {
  const { t } = useTranslation("settings");
  const editor = useQuestionEditor(initial, onClose);
  const { draft, busy } = editor;
  return (
    <form
      aria-label={t(draft.id ? "questions.editTitle" : "questions.newTitle")}
      className="space-y-4 py-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (editor.ready && !busy) void editor.save();
      }}
    >
      <TextArea
        autoFocus
        label={t("questions.text")}
        rows={2}
        value={draft.text}
        maxLength={SAVED_QUESTION_LIMITS.text}
        onChange={(event) => editor.change({ text: event.target.value })}
      />
      <TextField
        label={t("questions.name")}
        value={draft.name}
        placeholder={t("questions.nameHint")}
        maxLength={SAVED_QUESTION_LIMITS.name}
        onChange={(event) => editor.change({ name: event.target.value })}
      />
      {editor.confirming ? (
        // Its own key: the buttons of the form are not these ones, and "Cancel" takes the focus as it appears.
        <div
          key="confirm"
          role="group"
          aria-label={t("questions.delete")}
          className="flex flex-wrap items-center gap-2"
        >
          <p className="min-w-0 flex-1 basis-52 font-sans text-caption text-fg-muted pointer-coarse:text-label">
            {t("questions.deleteBody")}
          </p>
          <div className="ml-auto flex gap-2 pointer-coarse:gap-3">
            <Button autoFocus variant="ghost" size="xs" disabled={busy} onClick={() => editor.setConfirming(false)}>
              {t("questions.cancel")}
            </Button>
            <Button variant="danger" size="xs" disabled={busy} onClick={() => void editor.remove()}>
              {t("questions.delete")}
            </Button>
          </div>
        </div>
      ) : (
        <div key="write" className="flex flex-wrap items-center gap-2 pointer-coarse:gap-3">
          {draft.id && (
            <Button variant="danger-outline" size="xs" disabled={busy} onClick={() => editor.setConfirming(true)}>
              {t("questions.delete")}
            </Button>
          )}
          <div className="ml-auto flex gap-2 pointer-coarse:gap-3">
            <Button variant="ghost" size="xs" disabled={busy} onClick={onClose}>
              {t("questions.cancel")}
            </Button>
            <Button type="submit" size="xs" disabled={busy || !editor.ready}>
              {t("questions.save")}
            </Button>
          </div>
        </div>
      )}
    </form>
  );
}
