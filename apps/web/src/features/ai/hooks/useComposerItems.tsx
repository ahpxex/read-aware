import { useMemo, type ReactNode } from "react";
import { useAtomValue } from "jotai";
import { ImageSquare, PencilSimple } from "@phosphor-icons/react";
import type { ConversationTarget } from "@read-aware/core";
import { QuestionGlyph } from "@/components/QuestionGlyph";
import type { SavedQuestion } from "@/domain/saved-questions";
import {
  COMPOSER_IMAGE_ID,
  composerLayout,
  CORE_OVERFLOW_DEFAULTS,
  menuConfigAtom,
  questionMenuId,
  resolveSurfaceLayout,
  type MenuOverflowAction,
} from "@/features/menus";
import { useSavedQuestions } from "@/hooks/useSavedQuestions";
import { useTranslation } from "@/i18n";
import { useOpenAISettings } from "./useOpenAISettings";

/** One thing that goes with a message, or is one: beside the field an icon, behind the "+" a row. */
export type ComposerItem = MenuOverflowAction & { icon: ReactNode };

/**
 * What a composer has beside its field and behind its "+", as the reader
 * arranged it (Settings → Customize): adding an image, and the saved
 * questions. Where questions wait behind the "+", the way to change them comes
 * last.
 */
export function useComposerItems(
  chat: ConversationTarget["kind"],
  {
    disabled,
    attachImage,
    ask,
  }: { disabled: boolean; attachImage: () => void; ask: (question: SavedQuestion) => void },
): { beside: ComposerItem[]; inMenu: ComposerItem[]; manage: ComposerItem[] } {
  const { t } = useTranslation(["ai", "settings"]);
  const config = useAtomValue(menuConfigAtom);
  const questions = useSavedQuestions();
  const openQuestions = useOpenAISettings("ai/questions");
  const surface = chat === "global" ? "agentComposer" : "readerComposer";
  const { beside, inMenu } = useMemo(
    () =>
      composerLayout(
        resolveSurfaceLayout(config[surface], [COMPOSER_IMAGE_ID, ...questions.map(questionMenuId)], {
          defaultOverflowIds: CORE_OVERFLOW_DEFAULTS[surface],
        }),
      ),
    [config, questions, surface],
  );

  const item = (id: string): ComposerItem => {
    const question = questions.find((entry) => questionMenuId(entry) === id);
    return question
      ? {
          id,
          label: question.label,
          icon: <QuestionGlyph name={question.label} size={16} />,
          disabled,
          run: () => ask(question),
        }
      : { id, label: t("ai:chat.attachImage"), icon: <ImageSquare size={16} />, disabled, run: attachImage };
  };

  return {
    beside: beside.map(item),
    inMenu: inMenu.map(item),
    manage: inMenu.some((id) => id !== COMPOSER_IMAGE_ID)
      ? [
          {
            id: "manage",
            label: t("settings:questions.manage"),
            icon: <PencilSimple size={16} aria-hidden="true" />,
            run: openQuestions,
          },
        ]
      : [],
  };
}
