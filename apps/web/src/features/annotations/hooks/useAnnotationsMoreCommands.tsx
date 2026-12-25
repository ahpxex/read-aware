import { DownloadSimple, Export } from "@phosphor-icons/react";
import { useSetAtom } from "jotai";
import type { MenuOverflowAction } from "@/features/menus";
import { useTranslation } from "@/i18n";
import { isTauri } from "@/platform/environment";
import { annotationsPageRequestAtom } from "../state/page-request";

/** The notes page's rows in a phone's More menu: the import and the export, which have buttons on the page elsewhere. */
export function useAnnotationsMoreCommands(): MenuOverflowAction[] {
  const { t } = useTranslation("reader");
  const request = useSetAtom(annotationsPageRequestAtom);
  return [
    ...(isTauri()
      ? [
          {
            id: "annotations:import",
            label: t("marks.import.menu"),
            icon: <DownloadSimple size={16} aria-hidden="true" />,
            run: () => request("import"),
          },
        ]
      : []),
    {
      id: "annotations:export",
      label: t("marks.export.action"),
      icon: <Export size={16} aria-hidden="true" />,
      run: () => request("export"),
    },
  ];
}
