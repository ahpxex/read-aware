import { useAtom } from "jotai";
import type { HeaderPageSearch } from "@/features/navigation";
import { useTranslation } from "@/i18n";
import { annotationsSearchOpenAtom } from "../state/annotations-workspace";

/** The notes page's search, as a phone's header opens it: it looks through the notes, not the whole app. */
export function useAnnotationsHeaderSearch(): HeaderPageSearch {
  const { t } = useTranslation("reader");
  const [open, setOpen] = useAtom(annotationsSearchOpenAtom);
  return { label: t("marks.search"), open, onOpen: () => setOpen(true), onClose: () => setOpen(false) };
}
