import { Detail, Stack, surfaceBleedClassName } from "@read-aware/ui";
import { DictionaryEntryBody, DictionaryEntryHeading } from "@/features/reader/components/DictionaryEntryBody";
import { usePluginSurface } from "../hooks/usePluginSurface";
import type { PluginDetailView } from "../lib/plugin-types";
import { PluginActionGroup } from "./PluginActionGroup";
import { PluginBlocks } from "./PluginBlockRenderer";
import { PluginControlGroup } from "./PluginControlGroup";
import { PluginMetadata, PluginMetadataLine } from "./PluginMetadata";
import type { PluginResultRunner } from "./plugin-view-types";

type PluginDetailViewBodyProps = {
  view: PluginDetailView;
  stackDepth: number;
  busy: boolean;
  onResult: PluginResultRunner;
  /** Dialog hosts move commands into their fixed footer, others onto the title's line. */
  showActions?: boolean;
  /** False where the host shows the controls on the title's line. */
  showControls?: boolean;
  /**
   * Dialog hosts keep secondary metadata directly beneath the heading. On a
   * phone's sheet it comes at the end, with the actions, after what is read.
   */
  metadataPresentation?: "footer" | "header" | "end";
  /** Keep the heading fixed and scroll only the detail body. */
  scrollBody?: boolean;
};

export function PluginDetailViewBody({
  view,
  stackDepth,
  busy,
  onResult,
  showActions = true,
  showControls = true,
  metadataPresentation = "footer",
  scrollBody = false,
}: PluginDetailViewBodyProps) {
  // On a settings page an entry stands on its plate like any other block.
  const plated = usePluginSurface() === "plates";
  const firstBlock = view.content[0];
  const dictionary = !plated && firstBlock?.kind === "dictionary" ? firstBlock.entry : null;
  const remainingContent = dictionary ? view.content.slice(1) : view.content;
  const controls = showControls ? (view.controls ?? []) : [];
  const actions = showActions ? (view.actions ?? []) : [];
  const hasMetadata = Boolean(view.metadata && view.metadata.length > 0);
  const atEnd = metadataPresentation === "end";
  const body = dictionary ? (
    <Stack gap="lg">
      <DictionaryEntryBody entry={dictionary} />
      {remainingContent.length > 0 && (
        <PluginBlocks blocks={remainingContent} gap="relaxed" stackDepth={stackDepth} busy={busy} onResult={onResult} />
      )}
    </Stack>
  ) : (
    <PluginBlocks blocks={remainingContent} gap="relaxed" stackDepth={stackDepth} busy={busy} onResult={onResult} />
  );

  const content =
    atEnd && (hasMetadata || actions.length > 0) ? (
      <Stack gap="lg">
        {body}
        {hasMetadata && <PluginMetadataLine items={view.metadata!} />}
        {actions.length > 0 && (
          <PluginActionGroup actions={actions} busy={busy} display="toolbar" menuSide="top" onResult={onResult} />
        )}
      </Stack>
    ) : (
      body
    );

  return (
    <Detail
      className={scrollBody ? "min-h-0 flex-1" : undefined}
      // A scrolling body runs to the dialog's sides, its scrollbar at the border.
      bodyClassName={scrollBody ? surfaceBleedClassName : undefined}
      scrollable={scrollBody}
      header={
        dictionary ? (
          <Stack gap="sm" className="min-w-0">
            <DictionaryEntryHeading headword={dictionary.headword} pronunciation={dictionary.pronunciation} />
            {metadataPresentation === "header" && hasMetadata && <PluginMetadataLine items={view.metadata!} />}
          </Stack>
        ) : metadataPresentation === "header" && hasMetadata ? (
          // Level with the controls across from it.
          <div className="flex min-h-7 items-center">
            <PluginMetadataLine items={view.metadata!} />
          </div>
        ) : undefined
      }
      metadata={
        metadataPresentation === "footer" && hasMetadata ? <PluginMetadata items={view.metadata!} /> : undefined
      }
      actions={
        controls.length > 0 || (actions.length > 0 && !atEnd) ? (
          <Stack direction="horizontal" gap="sm" align="center" justify="end" wrap>
            {controls.length > 0 && <PluginControlGroup controls={controls} busy={busy} onResult={onResult} />}
            {actions.length > 0 && !atEnd && (
              <PluginActionGroup actions={actions} busy={busy} align="end" display="toolbar" onResult={onResult} />
            )}
          </Stack>
        ) : undefined
      }
    >
      {content}
    </Detail>
  );
}
