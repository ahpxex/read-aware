/**
 * What a surface's items are called and drawn with, for the pages that arrange
 * them: the same names and icons the live bars show.
 */
import type { ReactNode } from "react";
import { useAtomValue } from "jotai";
import { useLocale, useTranslation } from "@/i18n";
import {
  composerActionsAtom,
  contributionOrigin,
  contributionText,
  headerActionsAtom,
  renderPluginIcon,
  resolvePluginText,
  selectionActionsAtom,
  textUnitReaderModeAtom,
} from "@/features/plugins";
import { QuestionGlyph } from "@/components/QuestionGlyph";
import { TextAppIcon } from "@/components/TextAppIcon";
import { useSavedQuestions } from "@/hooks/useSavedQuestions";
import { useTextServices } from "@/hooks/useTextServices";
import { holdsQuestions } from "../lib/menu-catalog";
import { CORE_MENU_ITEMS, coreDestination } from "../lib/menu-registry";
import { isComposerSurface, pluginMenuId, questionMenuId, textAppMenuId, type MenuSurface } from "../state/menu-config";

export type ArrangedItem = {
  id: string;
  label: string;
  /** The plugin or app it comes from, or that it is a question of the reader's. */
  caption?: string;
  icon: ReactNode;
};

/** Label and icon for every item the surface can hold. Destinations carry the
 *  navigation's own name, the same one the bar and the shelf header show. */
export function useArrangedItems(surface: MenuSurface, ids: readonly string[]): Map<string, ArrangedItem> {
  const { t } = useTranslation("settings");
  const { t: tNav } = useTranslation("nav");
  const locale = useLocale();
  const headerActions = useAtomValue(headerActionsAtom);
  const selectionActions = useAtomValue(selectionActionsAtom);
  const textUnitReaderMode = useAtomValue(textUnitReaderModeAtom);
  const composerActions = useAtomValue(composerActionsAtom);
  const pluginActions =
    surface === "selection" ? selectionActions : isComposerSurface(surface) ? composerActions : headerActions;
  const textApps = useTextServices().apps;
  const questions = useSavedQuestions();

  const describe = (id: string): ArrangedItem | null => {
    const destination = coreDestination(id);
    if (destination) {
      return {
        id,
        label: tNav(`header.${destination.labelKey}`),
        icon: <destination.Icon size={15} weight="regular" aria-hidden="true" />,
      };
    }
    const action = pluginActions.find((entry) => pluginMenuId(entry.key) === id);
    if (action) {
      return {
        id,
        label: contributionText(action.title),
        caption: contributionOrigin(action),
        icon: renderPluginIcon(action.icon, 15),
      };
    }
    const app = surface === "selection" ? textApps.find((entry) => textAppMenuId(entry) === id) : undefined;
    if (app) {
      return { id, label: app.label, caption: t("menus.textAppCaption"), icon: <TextAppIcon app={app} size={15} /> };
    }
    const question = holdsQuestions(surface) ? questions.find((entry) => questionMenuId(entry) === id) : undefined;
    if (question) {
      return {
        id,
        label: question.label,
        caption: t("questions.title"),
        icon: <QuestionGlyph name={question.label} size={15} />,
      };
    }
    const meta = CORE_MENU_ITEMS[surface].find((item) => item.id === id);
    if (!meta) return null;
    if (meta.id === "core:navigator" && textUnitReaderMode) {
      return {
        id,
        label: resolvePluginText(textUnitReaderMode.copy.menuLabel, locale),
        icon: renderPluginIcon(textUnitReaderMode.icon, 15),
      };
    }
    return {
      id,
      label: String(t(`menus.items.${meta.labelKey}` as never)),
      icon: <meta.Icon size={15} weight="regular" aria-hidden="true" />,
    };
  };

  return new Map(
    ids
      .map(describe)
      .filter((item): item is ArrangedItem => item !== null)
      .map((item) => [item.id, item] as const),
  );
}
