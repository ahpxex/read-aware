import { useTranslation } from "@/i18n";
import { useAskAiEnabled } from "@/features/ai/hooks/useAskAiEnabled";
import { useReadingAiControls } from "@/features/ai/hooks/useReadingAiControls";
import { READING_AI_ICONS } from "@/features/ai/lib/reading-ai-icons";
import { SelectionMenu, type SelectionMenuProps, type SystemTextHandlers } from "@/features/selection";
import type { ReaderSelectionState } from "../lib/selection-overlay";

/**
 * 菜单只消费选区的锚点/文本/CFI —— 收窄类型后，逐句模式可以把静息句
 * 合成为同一形状喂进来，共用整套动作与用户自定义排布。
 */
export type ReaderSelectionMenuTarget = Pick<ReaderSelectionState, "anchorRect" | "cfiRange" | "text" | "captured"> & {
  context?: string;
};

type ReaderSelectionMenuProps = {
  selection: ReaderSelectionMenuTarget | null;
  onCopy: () => Promise<void> | void;
  onHighlight?: () => void;
  onUnderline?: () => void;
  onAddNote?: () => void;
  onAskAI?: () => void;
  /** When false, legacy core actions other than copy are hidden. */
  allowAnnotations?: boolean;
  /**
   * New marks and notes wait (the book was removed and not kept): their
   * actions stay in place, disabled, and their tooltips say why.
   */
  marksPaused?: boolean;
  /** Selection context for plugin-contributed actions (null hides them). */
  pluginInput?: SelectionMenuProps["pluginInput"];
  /** The operating system's text services for this passage (null hides them). */
  systemText?: SystemTextHandlers | null;
};

/**
 * The shared selection bar over a book's passage. Fixed-layout books offer
 * copy (and the system text services, which only read the text) without
 * marks; Ask AI needs the conversation feature; the reading AI actions join
 * the overflow.
 */
export function ReaderSelectionMenu({
  selection,
  onCopy,
  onHighlight,
  onUnderline,
  onAddNote,
  onAskAI,
  allowAnnotations = true,
  marksPaused = false,
  pluginInput = null,
  systemText = null,
}: ReaderSelectionMenuProps) {
  const { t } = useTranslation("reader");
  const { t: tMenus } = useTranslation("settings");
  const askEnabled = useAskAiEnabled();
  const readingAi = useReadingAiControls(!!selection, selection?.captured?.id ?? null);

  return (
    <SelectionMenu
      anchorRect={selection?.anchorRect ?? null}
      passageKey={`${selection?.cfiRange ?? ""} ${selection?.text ?? ""}`}
      onCopy={onCopy}
      onHighlight={allowAnnotations ? () => onHighlight?.() : undefined}
      onUnderline={allowAnnotations ? () => onUnderline?.() : undefined}
      onAddNote={allowAnnotations ? () => onAddNote?.() : undefined}
      ask={allowAnnotations && askEnabled ? { run: () => onAskAI?.() } : undefined}
      marksPausedReason={marksPaused ? t("bookRemoved.marksPaused") : undefined}
      pluginInput={pluginInput}
      systemText={systemText}
      extraEntries={readingAi.actions.map((action) => {
        const Icon = READING_AI_ICONS[action];
        return {
          id: `reading-ai:${action}`,
          label: tMenus(`ai.featureList.${action}.label`),
          icon: <Icon size={15} weight="regular" aria-hidden="true" />,
          disabled: readingAi.disabled(action),
          run: () => {
            void readingAi.run(action).catch(readingAi.report);
          },
        };
      })}
    />
  );
}
