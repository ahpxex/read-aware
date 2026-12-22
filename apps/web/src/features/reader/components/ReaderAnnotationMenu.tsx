import { useAskAiEnabled } from "@/features/ai/hooks/useAskAiEnabled";
import { MarkMenu, type MarkMenuProps } from "@/features/selection";

type ReaderAnnotationMenuProps = Omit<MarkMenuProps, "passageKey" | "ask" | "onAddNote"> & {
  /** The mark the menu is open on. */
  markId?: string;
  onAddNote: () => void;
  onAskAI: () => void;
};

/** The shared mark menu over a tapped highlight or underline of the book; Ask AI needs the conversation feature. */
export function ReaderAnnotationMenu({ markId = "", onAskAI, ...menu }: ReaderAnnotationMenuProps) {
  const askEnabled = useAskAiEnabled();
  return <MarkMenu {...menu} passageKey={markId} ask={askEnabled ? { run: onAskAI } : undefined} />;
}
