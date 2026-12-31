import { useId } from "react";
import type { FigureSource } from "@read-aware/core";
import { useTranslation } from "@/i18n";
import type { Drawing, FigureItem, Mark } from "@/features/ai/lib/figure";
import { inkColor } from "@/features/ai/lib/figure/paint";

function MarkShape({ mark }: { mark: Mark }) {
  switch (mark.type) {
    case "text":
      return (
        <text
          x={mark.x}
          y={mark.y}
          fontSize={mark.size}
          fontWeight={mark.weight}
          textAnchor={mark.anchor}
          fill={inkColor(mark.ink)}
        >
          {mark.text}
        </text>
      );
    case "path":
      return (
        <path
          d={mark.d}
          fill={mark.fill ? inkColor(mark.fill) : "none"}
          stroke={mark.stroke && inkColor(mark.stroke)}
          strokeWidth={mark.width}
          strokeDasharray={mark.dash?.join(" ")}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      );
    case "rect":
      return (
        <rect
          x={mark.x}
          y={mark.y}
          width={mark.width}
          height={mark.height}
          rx={mark.radius}
          fill={mark.fill ? inkColor(mark.fill) : "none"}
          stroke={mark.stroke && inkColor(mark.stroke)}
        />
      );
    case "circle":
      return <circle cx={mark.x} cy={mark.y} r={mark.radius} fill={inkColor(mark.fill)} />;
  }
}
const shapes = (marks: readonly Mark[]) => marks.map((mark, index) => <MarkShape key={index} mark={mark} />);

/** Room around an item for a finger, and for its outline when the keyboard is on it. */
const REACH = 4;

function Item({ item, onShow }: { item: FigureItem; onShow: (source: FigureSource) => void }) {
  const { t } = useTranslation("ai");
  const { source, box } = item;
  if (!source)
    return (
      <g>
        <title>{item.label}</title>
        {shapes(item.marks)}
      </g>
    );
  const show = () => onShow(source);
  return (
    // An SVG has no button of its own; the role, the key handling and the name make this one.
    <g
      role="button"
      tabIndex={0}
      aria-description={t("chat.figures.showInBook", { item: source.chapterTitle || item.label })}
      className="group/item cursor-pointer outline-none"
      onClick={show}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        show();
      }}
    >
      {/* Its name: the words in reading order, which are drawn in pieces and lines, and the chapter. */}
      <title>{[item.label, source.chapterTitle].filter(Boolean).join("\n")}</title>
      <rect
        x={box.x - REACH}
        y={box.y - REACH}
        width={box.width + REACH * 2}
        height={box.height + REACH * 2}
        rx={6}
        fill="transparent"
        className="group-focus-visible/item:stroke-fg group-focus-visible/item:[stroke-width:1.5]"
      />
      <g className="group-hover/item:underline group-hover/item:underline-offset-4">{shapes(item.marks)}</g>
    </g>
  );
}

/** A laid-out figure on the page. Its items are read out one by one, and those with a place in the book lead there. */
export function FigureDrawing({
  drawing,
  title,
  onShow,
}: {
  drawing: Drawing;
  title: string;
  onShow: (source: FigureSource) => void;
}) {
  const mask = useId();
  return (
    <svg
      role="group"
      aria-label={title}
      viewBox={`0 0 ${drawing.width} ${drawing.height}`}
      width={drawing.width}
      height={drawing.height}
      className="block h-auto max-w-full select-none overflow-visible"
    >
      {drawing.gaps?.length ? (
        <mask
          id={mask}
          maskUnits="userSpaceOnUse"
          x={-8}
          y={-8}
          width={drawing.width + 16}
          height={drawing.height + 16}
        >
          <rect x={-8} y={-8} width={drawing.width + 16} height={drawing.height + 16} fill="white" />
          {drawing.gaps.map((gap, index) => (
            <rect key={index} {...gap} fill="black" />
          ))}
        </mask>
      ) : null}
      <g aria-hidden="true" mask={drawing.gaps?.length ? `url(#${mask})` : undefined}>
        {shapes(drawing.marks)}
      </g>
      {drawing.items.map((item, index) => (
        <Item key={index} item={item} onShow={onShow} />
      ))}
    </svg>
  );
}
