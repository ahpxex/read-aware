import { useCallback } from "react";
import { useSetAtom } from "jotai";
import { settingsOpenAtom, settingsSectionRequestAtom } from "@/state/ui";

/** Opens Settings at the AI connection, or at the saved questions. */
export function useOpenAISettings(page: "ai" | "ai/questions" = "ai"): () => void {
  const setOpen = useSetAtom(settingsOpenAtom);
  const setSection = useSetAtom(settingsSectionRequestAtom);
  return useCallback(() => {
    setSection(page);
    setOpen(true);
  }, [page, setOpen, setSection]);
}
