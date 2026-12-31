import { Button, TextField } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { useKeptQuestion } from "../hooks/useKeptQuestion";

const LINK = "h-auto text-caption font-normal text-fg-muted hover:text-fg pointer-coarse:text-label";

/** Under the question just asked: keep it among the saved questions, and once kept, name it or take it back. */
export function KeepQuestion({ text }: { text: string }) {
  const { t } = useTranslation(["ai", "common"]);
  const question = useKeptQuestion(text);
  if (question.offered)
    return (
      <Button variant="link" className={LINK} disabled={question.busy} onClick={question.keep}>
        {t("chat.keep.offer")}
      </Button>
    );
  if (!question.kept) return null;
  if (question.name !== null)
    return (
      <form
        className="flex items-center gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          question.rename();
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
          // Only the name is given up: the panel around it stays open.
          event.preventDefault();
          event.stopPropagation();
          question.setName(null);
        }}
      >
        <TextField
          autoFocus
          label={t("chat.keep.name")}
          hideLabel
          variant="row"
          value={question.name}
          placeholder={question.kept.label}
          onChange={(event) => question.setName(event.target.value)}
          className="w-44"
        />
        <Button type="submit" variant="link" className={LINK} disabled={question.busy}>
          {t("chat.keep.done")}
        </Button>
      </form>
    );
  return (
    <div className="flex items-center gap-3 font-sans text-caption text-fg-subtle pointer-coarse:gap-4 pointer-coarse:text-label">
      <span role="status">{t("chat.keep.kept")}</span>
      <Button variant="link" className={LINK} onClick={() => question.setName(question.kept!.name)}>
        {t("chat.keep.rename")}
      </Button>
      <Button variant="link" className={LINK} disabled={question.busy} onClick={question.undo}>
        {t("common:undo.action")}
      </Button>
    </div>
  );
}
