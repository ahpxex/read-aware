import { useContext } from "react";
import {
  Alert,
  Body,
  Caption,
  Columns,
  DefinitionList,
  Divider,
  Eyebrow,
  Heading,
  InlineError,
  Metric,
  Plate,
  Quote,
  Section,
  SettingsGroup,
  Stack,
  Tag,
} from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { Markdown } from "@/features/ai/components/Markdown";
import { AppError } from "@read-aware/core";
import { describeError } from "@/i18n/describe-error";
import { DictionaryEntryBody, DictionaryEntryHeading } from "@/features/reader/components/DictionaryEntryBody";
import { PluginPlateTitleContext, PluginSurfaceContext, usePluginSurface } from "../hooks/usePluginSurface";
import { platedBlockRuns } from "../lib/plugin-view-layout";
import { AppPartsContext, BlockRoomContext } from "../lib/app-parts";
import { isAppBlock } from "../lib/plugin-view";
import type { PluginBlock, PluginBlockName, PluginLayoutGap } from "../lib/plugin-types";
import { PluginActionGroup } from "./PluginActionGroup";
import { PluginFormViewBody } from "./PluginFormViewBody";
import { PluginListViewBody } from "./PluginListViewBody";
import { PluginTableViewBody } from "./PluginTableViewBody";
import { PluginTreeViewBody } from "./PluginTreeViewBody";
import { PluginImageViewBody } from "./PluginImageViewBody";
import { PluginDrawingBody } from "./PluginDrawingBody";
import { PluginEditorViewBody } from "./PluginEditorViewBody";
import { PluginParallelTextBlock } from "./PluginParallelTextBlock";
import { PluginProgressBlock } from "./PluginProgressBlock";
import type { PluginResultRunner } from "./plugin-view-types";

type PluginBlocksProps = {
  blocks: PluginBlock[];
  gap?: PluginLayoutGap;
  stackDepth: number;
  busy: boolean;
  onResult: PluginResultRunner;
};

const gapMap = {
  tight: "sm",
  normal: "md",
  relaxed: "lg",
} as const;

const toneClasses = {
  default: "text-fg",
  muted: "text-fg-muted",
  subtle: "text-fg-subtle",
} as const;

export function PluginBlocks({ blocks, gap = "normal", stackDepth, busy, onResult }: PluginBlocksProps) {
  const surface = usePluginSurface();
  const rest = { stackDepth, busy, onResult };
  if (surface === "plates") return <PlatedBlocks blocks={blocks} {...rest} />;
  if (surface === "plate")
    return blocks.map((block, index) =>
      // A form's fields and a list's items are the plate's own rows.
      block.kind === "form" || block.kind === "list" ? (
        <PluginBlockRenderer key={index} block={block} {...rest} />
      ) : (
        <PluginSurfaceContext.Provider key={index} value="inset">
          <Plate.Block className={cn(index > 0 && blocks[index - 1]!.kind === "text" && "pt-0")}>
            <PluginBlockRenderer block={block} {...rest} />
          </Plate.Block>
        </PluginSurfaceContext.Provider>
      ),
    );
  if (surface === "page") return <PageBlocks blocks={blocks} gap={gap} {...rest} />;
  return (
    <Stack gap={gapMap[gap]}>
      {blocks.map((block, index) => (
        // A titled part keeps the distance groups of settings have between them.
        <div key={index} className={cn("min-w-0", block.kind === "section" && index > 0 && "pt-5")}>
          <PluginBlockRenderer block={block} stackDepth={stackDepth} busy={busy} onResult={onResult} />
        </div>
      ))}
    </Stack>
  );
}

/** A page's blocks: the app's parts bring their own space, as on the page they come from; the others are columns between them. */
function PageBlocks({ blocks, ...rest }: PluginBlocksProps) {
  const runs: PluginBlock[][] = [];
  for (const block of blocks) {
    const last = runs.at(-1);
    if (last && !isAppPart(block) && !isAppPart(last[0]!)) last.push(block);
    else runs.push([block]);
  }
  return runs.map((run, index) =>
    isAppPart(run[0]!) ? (
      <PluginBlockRenderer key={index} block={run[0]!} {...rest} />
    ) : (
      <PluginSurfaceContext.Provider key={index} value="column">
        <div className={cn("min-w-0", index < runs.length - 1 && "pb-8")}>
          <PluginBlocks blocks={run} {...rest} />
        </div>
      </PluginSurfaceContext.Provider>
    ),
  );
}

const isAppPart = (block: PluginBlock): boolean => block.kind === "block" && isAppBlock(block.block);

/** A block named in a view: a part of the app, where the view has a page to itself, or a plugin's. */
function NamedBlock({ name }: { name: PluginBlockName }) {
  const parts = useContext(AppPartsContext);
  const room = useContext(BlockRoomContext);
  if (!parts) return null;
  if (!isAppBlock(name)) return <parts.PluginBlock name={name} />;
  const Part = parts.blocks[name];
  return room === "page" ? <Part /> : null;
}

function BooksBlock({ block: { books, layout, size } }: { block: Extract<PluginBlock, { kind: "books" }> }) {
  const parts = useContext(AppPartsContext);
  return parts && <parts.Books books={books} layout={layout} size={size} />;
}

/** A settings page's blocks: every section a group of its own, what stands between them on plates. */
function PlatedBlocks({ blocks, ...rest }: Omit<PluginBlocksProps, "gap">) {
  const title = useContext(PluginPlateTitleContext);
  const runs = platedBlockRuns(blocks);
  // Plates further down go on from what stands above them.
  const first = runs.find((run) => run.kind !== "bare");
  return (
    <Stack className="gap-6.5">
      {runs.map((run, index) =>
        run.kind === "section" ? (
          <SettingsGroup
            key={index}
            title={run.section.title}
            description={run.section.description}
            aside={
              run.section.actions?.length ? (
                <div className="ml-auto">
                  <PluginActionGroup
                    actions={run.section.actions}
                    busy={rest.busy}
                    align="end"
                    display="toolbar"
                    onResult={rest.onResult}
                  />
                </div>
              ) : undefined
            }
          >
            <PluginSurfaceContext.Provider value="plate">
              <PluginBlocks blocks={run.section.blocks} {...rest} />
            </PluginSurfaceContext.Provider>
          </SettingsGroup>
        ) : run.kind === "bare" ? (
          <PluginSurfaceContext.Provider key={index} value="inset">
            <PluginBlockRenderer block={run.block} {...rest} />
          </PluginSurfaceContext.Provider>
        ) : (
          <SettingsGroup key={index} title={run === first ? title : undefined}>
            <PluginSurfaceContext.Provider value="plate">
              <PluginBlocks blocks={run.blocks} {...rest} />
            </PluginSurfaceContext.Provider>
          </SettingsGroup>
        ),
      )}
    </Stack>
  );
}

function PluginBlockRenderer({
  block,
  stackDepth,
  busy,
  onResult,
}: {
  block: PluginBlock;
  stackDepth: number;
  busy: boolean;
  onResult: PluginResultRunner;
}) {
  const surface = usePluginSurface();
  if (block.kind === "markdown") {
    return <Markdown>{block.markdown}</Markdown>;
  }
  if (block.kind === "text") {
    const tone = toneClasses[block.tone ?? "default"];
    if (block.variant === "heading") {
      return (
        <Heading size="lg" className={tone}>
          {block.text}
        </Heading>
      );
    }
    if (block.variant === "eyebrow") return <Eyebrow className={tone}>{block.text}</Eyebrow>;
    // A paragraph: as an inline span it would take the line height of what it stands in.
    if (block.variant === "caption")
      return (
        <Caption as="p" className={tone}>
          {block.text}
        </Caption>
      );
    return <Body className={`ra-content-type ${tone}`}>{block.text}</Body>;
  }
  if (block.kind === "heading") {
    return (
      <Stack gap="xs">
        <h3 className="text-balance font-sans text-base font-semibold text-fg">{block.text}</h3>
        {block.caption && <p className="font-sans text-label text-fg-muted">{block.caption}</p>}
      </Stack>
    );
  }
  if (block.kind === "dictionary") {
    return (
      <Stack gap="md">
        <DictionaryEntryHeading headword={block.entry.headword} pronunciation={block.entry.pronunciation} />
        <DictionaryEntryBody entry={block.entry} />
      </Stack>
    );
  }
  if (block.kind === "keyValue") {
    return <DefinitionList items={block.rows} variant={block.layout ?? "inline"} columns={block.columns ?? 1} />;
  }
  if (block.kind === "quote") {
    return <Quote attribution={block.caption}>{block.text}</Quote>;
  }
  if (block.kind === "parallelText") {
    return <PluginParallelTextBlock block={block} onResult={onResult} />;
  }
  if (block.kind === "actions") {
    return <PluginActionGroup actions={block.actions} busy={busy} align={block.align} onResult={onResult} />;
  }
  if (block.kind === "metric") {
    return <Metric label={block.label} value={block.value} description={block.description} />;
  }
  if (block.kind === "progress") {
    return <PluginProgressBlock block={block} onResult={onResult} />;
  }
  if (block.kind === "tags") {
    return (
      <Stack gap="sm">
        {block.label && <Caption className="text-fg-subtle">{block.label}</Caption>}
        <Stack direction="horizontal" gap="sm" align="center" wrap>
          {block.values.map((value) => (
            <Tag key={value}>{value}</Tag>
          ))}
        </Stack>
      </Stack>
    );
  }
  if (block.kind === "error") {
    return <InlineError>{describeError(new AppError(block.code, "")).body}</InlineError>;
  }
  if (block.kind === "alert") {
    return (
      <Alert title={block.title} variant={block.variant}>
        {block.message}
      </Alert>
    );
  }
  if (block.kind === "divider") return <Divider />;
  if (block.kind === "block") return <NamedBlock name={block.block} />;
  if (block.kind === "books") return <BooksBlock block={block} />;
  if (block.kind === "section") {
    return (
      <Section
        title={block.title}
        quiet={surface === "panel"}
        description={block.description}
        actions={
          block.actions?.length ? (
            <PluginActionGroup actions={block.actions} busy={busy} align="end" display="toolbar" onResult={onResult} />
          ) : undefined
        }
      >
        <PluginBlocks blocks={block.blocks} gap={block.gap} stackDepth={stackDepth} busy={busy} onResult={onResult} />
      </Section>
    );
  }
  if (block.kind === "group") {
    return (
      <PluginBlocks blocks={block.blocks} gap={block.gap} stackDepth={stackDepth} busy={busy} onResult={onResult} />
    );
  }
  if (block.kind === "columns") {
    return (
      <Columns gap={gapMap[block.gap ?? "normal"]} align={block.align}>
        {block.cells.map((cell, index) => (
          <Columns.Item key={index} weight={cell.weight} minWidth={cell.minWidth}>
            <PluginBlocks blocks={cell.blocks} stackDepth={stackDepth} busy={busy} onResult={onResult} />
          </Columns.Item>
        ))}
      </Columns>
    );
  }
  if (block.kind === "row") {
    return (
      <Columns align={block.align}>
        {block.cells.map((cell, index) => (
          <Columns.Item key={index} weight={cell.weight} minWidth="compact">
            <PluginBlockRenderer block={cell.block} stackDepth={stackDepth} busy={busy} onResult={onResult} />
          </Columns.Item>
        ))}
      </Columns>
    );
  }
  if (block.kind === "list") {
    return <PluginListViewBody view={block} busy={busy} onResult={onResult} />;
  }
  if (block.kind === "table") return <PluginTableViewBody view={block} busy={busy} onResult={onResult} />;
  if (block.kind === "tree") return <PluginTreeViewBody view={block} busy={busy} onResult={onResult} />;
  if (block.kind === "image") return <PluginImageViewBody view={block} />;
  if (block.kind === "drawing") return <PluginDrawingBody view={block} onResult={onResult} />;
  if (block.kind === "editor") return <PluginEditorViewBody view={block} busy={busy} onResult={onResult} />;
  return <PluginFormViewBody key={stackDepth} view={block} busy={busy} onResult={onResult} />;
}
