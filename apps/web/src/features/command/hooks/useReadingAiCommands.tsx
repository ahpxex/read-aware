import { useTranslation } from "@/i18n";
import { useMemo } from "react";
import { useReadingAiControls } from "@/features/ai/hooks/useReadingAiControls";
import { READING_AI_MENU_ITEMS } from "@/features/menus";
import type { CommandItem } from "../lib/build-commands";

export function useReadingAiCommands(active: boolean): CommandItem[] {
  const controls = useReadingAiControls(active),
    { t } = useTranslation("settings");
  return useMemo(
    () =>
      // Like the reading history's, these act on the open book: without one they are not offered.
      (controls.ready ? READING_AI_MENU_ITEMS : []).map(({ action, labelKey, Icon }) => {
        return {
          id: `reading-ai:${action}`,
          kind: "action",
          group: "goto",
          title: t(`menus.items.${labelKey}` as never),
          icon: <Icon size={16} weight="regular" aria-hidden="true" />,
          disabled: controls.disabled(action),
          perform: (signal?: AbortSignal) => controls.run(action, signal),
        } satisfies CommandItem;
      }),
    [controls, t],
  );
}
