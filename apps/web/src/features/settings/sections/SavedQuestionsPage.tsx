/**
 * Settings → AI → Saved questions: what the reader asks again at one press.
 * Each opens where it stands; until there is one, a few to start from stand
 * in their place.
 */
import { Plus } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { Trans } from "react-i18next";
import { Button, ItemList, Plate, SettingsGroup } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { QuestionGlyph } from "@/components/QuestionGlyph";
import { useSavedQuestions } from "@/hooks/useSavedQuestions";
import { QuestionForm } from "../components/QuestionForm";
import { SettingsLink } from "../components/SettingsLink";
import { SettingsPage } from "../components/SettingsPage";
import type { QuestionDraft } from "../hooks/useQuestionEditor";

const STARTERS = ["plain", "words", "quiz"] as const;
/** The place of a question not written yet, after those that are. */
const NEW = "new";

type Listed = QuestionDraft & { key: string; label: string };

export function SavedQuestionsPage() {
  const { t } = useTranslation("settings");
  const questions = useSavedQuestions();
  const [editing, setEditing] = useState<string | null>(null);
  /** The one just closed. */
  const [closed, setClosed] = useState<string | null>(null);
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const addRef = useRef<HTMLButtonElement>(null);
  // Its row takes the focus back; a new question or one that is gone has none.
  useEffect(() => {
    if (closed !== null) (rows.current.get(closed) ?? addRef.current)?.focus();
  }, [closed]);
  const listed: readonly Listed[] =
    questions.length > 0
      ? questions.map((question) => ({ ...question, key: question.id }))
      : STARTERS.map((starter) => {
          const name = t(`questions.starter.${starter}.name`);
          return { key: starter, name, label: name, text: t(`questions.starter.${starter}.text`) };
        });
  const open = (key: string) => {
    setEditing(key);
    setClosed(null);
  };
  const close = () => {
    setClosed(editing);
    setEditing(null);
  };

  return (
    <SettingsPage
      title={t("questions.title")}
      description={
        <Trans ns="settings" i18nKey="questions.place" components={{ menus: <SettingsLink page="menus" /> }} />
      }
    >
      <div>
        <SettingsGroup title={t(questions.length > 0 ? "questions.mine" : "questions.starters")}>
          <ItemList className="py-1.25">
            {listed.map(({ key, label, ...question }) =>
              editing === key ? (
                <li key={key}>
                  <QuestionForm initial={question} onClose={close} />
                </li>
              ) : (
                <ItemList.Item
                  key={key}
                  ref={(row) => {
                    if (row) rows.current.set(key, row);
                    else rows.current.delete(key);
                  }}
                  icon={<QuestionGlyph name={label} size={15} />}
                  title={question.name || question.text}
                  subtitle={question.name ? question.text : undefined}
                  disclosure="none"
                  onClick={() => open(key)}
                />
              ),
            )}
          </ItemList>
        </SettingsGroup>
        {editing === NEW ? (
          <div className="mt-3">
            <Plate>
              <QuestionForm initial={{ name: "", text: "" }} onClose={close} />
            </Plate>
          </div>
        ) : (
          <Button ref={addRef} variant="outline" size="xs" className="mt-3" onClick={() => open(NEW)}>
            <Plus size={13} aria-hidden="true" />
            {t("questions.add")}
          </Button>
        )}
      </div>
    </SettingsPage>
  );
}
