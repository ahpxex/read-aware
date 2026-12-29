import type { CSSProperties, ReactNode } from "react";
import { cn } from "@read-aware/ui/cn";
import type { AppLocale } from "@/i18n";
import {
  authorColumns,
  columnTracking,
  standsInColumns,
  taperLines,
  titleColumns,
  widestLine,
  type Colophon as ColophonText,
} from "../lib/colophon";

type Props = { colophon: ColophonText; locale: AppLocale };

/**
 * The closing words of a book, set as its language's printers set them. The
 * sizes are those of a book's page, fitted to what it says and to the room it
 * has, not steps of the app's type scale.
 */
export function Colophon({ colophon, locale }: Props) {
  return (
    <div lang={locale} className="w-full font-serif">
      {standsInColumns(locale) ? <RuledColumns colophon={colophon} /> : <TaperedLines colophon={colophon} />}
    </div>
  );
}

/** Paddings are named by side: `py` and `px` follow the direction of the writing, which runs down here. */
function Column({ children, className, style }: { children: ReactNode; className?: string; style?: CSSProperties }) {
  return (
    <div
      className={cn("shrink-0 border-l border-current/25 pt-7 pb-7 whitespace-nowrap last:border-l-0", className)}
      style={{ writingMode: "vertical-rl", ...style }}
    >
      {children}
    </div>
  );
}

/** A printer's box: a heavy rule around a fine one, the columns read from the right. */
function RuledColumns({ colophon: { opening, title, author, clauses } }: { colophon: ColophonText }) {
  const heading = titleColumns(title);
  const authors = author ? authorColumns(author) : [];
  const letterSpacing = `${columnTracking(clauses)}em`;
  return (
    <div className="mx-auto w-max border-[2.5px] border-current p-[3px]">
      <div className="flex h-[21rem] flex-row-reverse border border-current leading-none max-sm:h-[20rem]">
        <h1
          className="flex shrink-0 flex-col justify-center gap-[0.5em] pt-7 pr-5 pb-7 pl-5 font-normal whitespace-nowrap max-sm:pr-4 max-sm:pl-4"
          style={{ writingMode: "vertical-rl", fontSize: `${heading.rem}rem`, letterSpacing: "0.2em" }}
        >
          <span className="sr-only">{opening} </span>
          {heading.lines.map((line) => (
            <span key={line} className="block">
              {line}
            </span>
          ))}
        </h1>
        {authors.length > 0 && (
          <Column
            className="flex min-w-10 flex-col items-stretch justify-center gap-[0.5em] pr-3 pl-3 text-end text-base max-sm:min-w-9 max-sm:pr-2.5 max-sm:pl-2.5"
            style={{ letterSpacing: authors.length > 1 ? 0 : letterSpacing }}
          >
            {authors.map((line) => (
              <span key={line} className="block">
                {line}
              </span>
            ))}
          </Column>
        )}
        {clauses.map((clause) => (
          <Column key={clause} className="flex w-10 items-center text-base max-sm:w-9" style={{ letterSpacing }}>
            {clause}
          </Column>
        ))}
      </div>
    </div>
  );
}

/** "Here ends", the title, and lines that each run shorter than the last. */
function TaperedLines({ colophon: { opening, title, author, clauses } }: { colophon: ColophonText }) {
  const lines = taperLines([author, ...clauses].filter(Boolean).join(", "));
  return (
    <div className="@container text-center">
      <h1 className="mx-auto max-w-[32rem] font-normal">
        <span className="block text-base tracking-[0.06em] text-fg-muted">{opening} </span>
        <span className={cn("mt-3 block text-balance", title.length > 60 ? "text-2xl" : "text-3xl")}>{title}</span>
      </h1>
      <p
        className="mt-5 leading-[1.6] oldstyle-nums"
        // The widest line has to fit a phone's page whole: it is the shape that closes the book.
        style={{ fontSize: `min(1.125rem, ${(100 / (widestLine(lines) * 0.5)).toFixed(2)}cqw)` }}
      >
        {lines.map((line, index) => (
          <span key={index} className="block whitespace-nowrap">
            {line}{" "}
          </span>
        ))}
      </p>
    </div>
  );
}
