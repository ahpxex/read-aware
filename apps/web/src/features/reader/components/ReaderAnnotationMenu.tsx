import { MarkMenu, type MarkMenuProps } from "@/features/selection";

type ReaderAnnotationMenuProps = Omit<MarkMenuProps, "passageKey" | "ask" | "onAddNote"> & {
  /** The mark the menu is open on. */
  markId?: string;
  onAddNote: () => void;
  onAskAI: () => void;
};

/** The shared mark menu over a tapped highlight or underline of the book. */
export function ReaderAnnotationMenu({ markId = "", onAskAI, ...menu }: ReaderAnnotationMenuProps) {
  return <MarkMenu {...menu} passageKey={markId} ask={{ run: onAskAI }} />;
}
