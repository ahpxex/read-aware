import { memo, useMemo, useRef } from "react";
import { Button, Skeleton } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useSourcePicking } from "../hooks/useSourcePicking";
import type { PluginBlock } from "../lib/plugin-types";
import { inSpan, sourceTokens, type SourceSpan } from "../lib/source-words";
import type { PluginResultRunner } from "./plugin-view-types";

type PluginParallelTextBlockProps = {
  block: Extract<PluginBlock, { kind: "parallelText" }>;
  onResult: PluginResultRunner;
};

/**
 * A text and its counterpart, each pair of parts level with one another: side
 * by side where the surface is wide enough, one under the other on a phone.
 * The source is set back, since the reader has just read it.
 */
export function PluginParallelTextBlock({ block, onResult }: PluginParallelTextBlockProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const { current, picked, offer, room, handlers } = useSourcePicking(block, rootRef, onResult);
  const next = block.pending ? block.parts.findIndex((part) => part.target === undefined) : -1;
  return (
    <div className="@container">
      <div
        ref={rootRef}
        aria-busy={block.pending || undefined}
        className="group/parallel relative flex flex-col gap-5 text-pretty font-serif text-base leading-relaxed @xl:gap-4"
        {...handlers}
      >
        {block.parts.map((part, index) => (
          <div key={index} className="grid gap-1.5 @xl:grid-cols-2 @xl:gap-8">
            <Source
              text={part.source}
              part={index}
              pickable={block.pick !== undefined}
              current={current.part === index ? current.start : null}
              picked={picked && picked.from.part <= index && picked.to.part >= index ? picked : null}
            />
            <div
              data-target=""
              dir="auto"
              lang={block.targetLanguage}
              className="min-w-0 text-fg [overflow-wrap:anywhere] group-data-[selecting=source]/parallel:select-none"
            >
              {part.target ??
                (block.pending && (
                  // As tall as the line that takes its place. One under the other, every
                  // part keeps that line, so that the text hardly moves while it is read.
                  <div className={cn("flex h-[1lh] items-center", index !== next && "@xl:hidden")}>
                    {index === next && <Skeleton className="w-2/3" />}
                  </div>
                ))}
            </div>
          </div>
        ))}
        {offer && (
          <Button
            data-offer=""
            size="sm"
            variant="outline"
            // The press must not take the selection it is about away.
            onMouseDown={(event) => event.preventDefault()}
            onClick={offer.take}
            style={{ left: offer.at.left, top: offer.at.top }}
            className={cn(
              "absolute z-10 mt-1.5 bg-[var(--ra-main-surface-color)] font-sans",
              offer.at.flip && "-translate-x-full",
            )}
          >
            {block.pick?.label}
          </Button>
        )}
        {/* All of it at once when it is needed; given back gradually, so the text glides down again. */}
        {room && (
          <div
            aria-hidden="true"
            style={room}
            className={cn(
              room.height === 0 && "transition-[height] duration-250 ease-out motion-reduce:transition-none",
            )}
          />
        )}
      </div>
    </div>
  );
}

type SourceProps = {
  text: string;
  part: number;
  pickable: boolean;
  /** Where the word the keyboard is at starts, if it is in this part. */
  current: number | null;
  picked: SourceSpan | null;
};

/** One part of the source. Memoized: a counterpart being written redraws the block many times a second. */
const Source = memo(function Source({ text, part, pickable, current, picked }: SourceProps) {
  const tokens = useMemo(() => (pickable ? sourceTokens(text) : []), [pickable, text]);
  // The first word stands in for the tab stop until the keyboard has been somewhere.
  const stop = current === 0 ? tokens.find((token) => token.word)?.start : current;
  return (
    <div
      data-source=""
      dir="auto"
      className="min-w-0 text-fg-muted [overflow-wrap:anywhere] group-data-[selecting=target]/parallel:select-none"
    >
      {pickable
        ? tokens.map((token) => {
            const lit = picked !== null && inSpan(picked, part, token);
            // Words picked together are one mark, rounded at its own ends only.
            const starts = lit && picked.from.part === part && picked.from.start === token.start;
            const ends = lit && picked.to.part === part && picked.to.end === token.end;
            const word = text.slice(token.start, token.end);
            return token.word ? (
              // Not a `<button>`: a text of them could neither be selected nor broken over lines.
              <span
                key={token.start}
                role="button"
                tabIndex={token.start === stop ? 0 : -1}
                data-pickable=""
                data-part={part}
                data-start={token.start}
                data-end={token.end}
                className={cn(
                  "cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-fg",
                  lit ? "bg-fill-strong text-fg" : "rounded-mark hover:bg-fill hover:text-fg",
                  starts && "rounded-s-mark",
                  ends && "rounded-e-mark",
                )}
              >
                {word}
              </span>
            ) : (
              <span key={token.start} className={cn(lit && "bg-fill-strong text-fg")}>
                {word}
              </span>
            );
          })
        : text}
    </div>
  );
});
