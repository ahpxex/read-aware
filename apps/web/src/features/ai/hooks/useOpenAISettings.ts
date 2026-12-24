import { useCallback } from "react";
import { useSetAtom } from "jotai";
import { settingsOpenAtom, settingsSectionRequestAtom } from "@/state/ui";

/** Opens Settings at the AI connection. */
export function useOpenAISettings(): () => void {
  const setOpen = useSetAtom(settingsOpenAtom);
  const setSection = useSetAtom(settingsSectionRequestAtom);
  return useCallback(() => {
    setSection("ai");
    setOpen(true);
  }, [setOpen, setSection]);
}
