import { DownloadSimple } from "@phosphor-icons/react";
import { useSetAtom } from "jotai";
import type { MenuOverflowAction } from "@/features/menus";
import { useTranslation } from "@/i18n";
import { isTauri } from "@/platform/environment";
import { annotationImportRequestedAtom } from "../state/import-request";

/** The notes page's row in a phone's More menu: the import, which has a button on the page elsewhere. */
export function useAnnotationsMoreCommands(): MenuOverflowAction[] {
  const { t } = useTranslation("reader");
  const request = useSetAtom(annotationImportRequestedAtom);
  if (!isTauri()) return [];
  return [
    {
      id: "annotations:import",
      label: t("marks.import.menu"),
      icon: <DownloadSimple size={16} aria-hidden="true" />,
      run: () => request(true),
    },
  ];
}
