import type { ReactNode } from "react";
import { useAtomValue } from "jotai";
import { ImageSquare, PencilSimple } from "@phosphor-icons/react";
import type { ConversationTarget } from "@read-aware/core";
import { QuestionGlyph } from "@/components/QuestionGlyph";
import type { SavedQuestion } from "@/domain/saved-questions";
import { pluginMenuId, questionMenuId, useMenuLayouts, type MenuOverflowAction } from "@/features/menus";
import { renderPluginIcon } from "@/features/plugins";
import {
  actionEnabled,
  actionVisible,
  composerActionsAtom,
  type RegisteredComposerAction,
} from "@/features/plugins/runtime";
import { useSavedQuestions } from "@/hooks/useSavedQuestions";
import { useTranslation } from "@/i18n";
import { contributionText } from "@/i18n/plugin-text";
import { useOpenAISettings } from "./useOpenAISettings";

/** One thing that goes with a message, or is one: beside the field an icon, behind the "+" a row. */
export type ComposerItem = MenuOverflowAction & { icon: ReactNode };

/**
 * What a composer has beside its field and behind its "+", as the reader
 * arranged it (Settings → Customize): adding an image, the saved questions,
 * and what plugins offer there. The way to write and change those comes last behind the "+", before
 * there is one too: that is where a reader finds out about them.
 */
export function useComposerItems(
  chat: ConversationTarget["kind"],
  {
    disabled,
    attachImage,
    ask,
    choose,
  }: {
    disabled: boolean;
    attachImage: () => void;
    ask: (question: SavedQuestion) => void;
    choose: (action: RegisteredComposerAction) => void;
  },
): { beside: ComposerItem[]; inMenu: ComposerItem[]; manage: ComposerItem[] } {
  const { t } = useTranslation(["ai", "settings"]);
  const pluginActions = useAtomValue(composerActionsAtom);
  const questions = useSavedQuestions();
  const openQuestions = useOpenAISettings("ai/questions");
  const { visible, overflow } = useMenuLayouts()[chat === "global" ? "agentComposer" : "readerComposer"];

  const item = (id: string): ComposerItem[] => {
    const question = questions.find((entry) => questionMenuId(entry) === id);
    if (question) {
      const icon = <QuestionGlyph name={question.label} size={16} />;
      return [{ id, label: question.label, icon, disabled, run: () => ask(question) }];
    }
    const action = pluginActions.find((entry) => pluginMenuId(entry.key) === id);
    if (action) {
      if (!actionVisible(action)) return [];
      return [
        {
          id,
          label: contributionText(action.title),
          icon: renderPluginIcon(action.icon, 16),
          // Its words wait in the field: a reply still being written is no reason not to choose them.
          disabled: !actionEnabled(action),
          checked: action.state?.checked,
          run: () => choose(action),
        },
      ];
    }
    return [{ id, label: t("ai:chat.attachImage"), icon: <ImageSquare size={16} />, disabled, run: attachImage }];
  };

  return {
    beside: visible.flatMap(item),
    inMenu: overflow.flatMap(item),
    manage: [
      {
        id: "manage",
        label: t("settings:questions.manage"),
        icon: <PencilSimple size={16} aria-hidden="true" />,
        run: openQuestions,
      },
    ],
  };
}
