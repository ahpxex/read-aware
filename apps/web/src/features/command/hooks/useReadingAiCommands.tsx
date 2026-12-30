import { useTranslation } from "@/i18n";
import { useMemo } from "react";
import { useReadingAiControls } from "@/features/ai/hooks/useReadingAiControls";
import { READING_AI_MENU_ITEMS, questionMenuId } from "@/features/menus";
import { QuestionGlyph } from "@/components/QuestionGlyph";
import { useSavedQuestions } from "@/hooks/useSavedQuestions";
import type { CommandItem } from "../lib/build-commands";

/** What the companion does with the passage or its chapter at one press, and the reader's saved questions. */
export function useReadingAiCommands(active: boolean): CommandItem[] {
  const controls = useReadingAiControls(active),
    questions = useSavedQuestions(),
    { t } = useTranslation("settings");
  return useMemo(
    () =>
      // Like the reading history's, these act on the open book: without one they are not offered.
      !controls.ready
        ? []
        : [
            ...READING_AI_MENU_ITEMS.map(
              ({ action, labelKey, Icon }) =>
                ({
                  id: `reading-ai:${action}`,
                  kind: "action",
                  group: "goto",
                  title: t(`menus.items.${labelKey}` as never),
                  icon: <Icon size={16} weight="regular" aria-hidden="true" />,
                  disabled: controls.disabled(action),
                  perform: (signal?: AbortSignal) => controls.run(action, signal),
                }) satisfies CommandItem,
            ),
            ...questions.map(
              (question) =>
                ({
                  id: questionMenuId(question),
                  kind: "action",
                  group: "goto",
                  title: question.label,
                  icon: <QuestionGlyph name={question.label} size={16} />,
                  disabled: controls.noPassage,
                  perform: (signal?: AbortSignal) => controls.ask(question.text, signal),
                }) satisfies CommandItem,
            ),
          ],
    [controls, questions, t],
  );
}
