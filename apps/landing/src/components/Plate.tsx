import type { Locale } from "../lib/i18n";
import { illustrationLocale } from "../lib/illustrations";
import type { TopicLocale } from "./TopicPage";

// Cache-buster for the illustrations (bump when drawing them again); the
// homepage's preloads in scripts/prerender.mjs carry the same one.
const ILLUSTRATION_VERSION = "?v=2613";

/**
 * The illustrations of public/illustrations/<locale>, and the size each is
 * drawn at. Every language has its own, with its own books in them; the shelf
 * alone is drawn for the languages that have topic pages.
 */
const ILLUSTRATIONS = {
  library: { width: 1400, height: 910 },
  reader: { width: 1800, height: 1120 },
  memory: { width: 1800, height: 1120 },
  plugins: { width: 1800, height: 1120 },
  sync: { width: 1800, height: 960 },
} as const;

const source = (locale: Locale, name: string, theme: "light" | "dark") =>
  `/illustrations/${illustrationLocale(locale)}/${name}-${theme}.webp${ILLUSTRATION_VERSION}`;

type PlateProps = { alt: string; caption: string } & (
  | { base: "library"; locale: TopicLocale }
  | { base: Exclude<keyof typeof ILLUSTRATIONS, "library">; locale: Locale }
);

const DARK = "(prefers-color-scheme: dark)";
const NARROW = "(max-width: 639px)";
const CAPTION = "mt-4 text-[0.9375rem] italic leading-normal text-fg-muted";

/** Centers a picture on the text column, which it may be wider than. */
const STANDS_OUT = "relative left-1/2 block h-auto max-w-none -translate-x-1/2";

/**
 * The app in use, drawn among figures from an old engraving
 * (marketing/illustrations), with a plain caption. The drawings are transparent
 * and stand on the page itself, so they take no frame. Each exists in a light
 * and a dark take; the <picture> serves whichever matches the visitor's color
 * scheme, so the app in it always wears the page's palette.
 */
export function Plate({ base, locale, alt, caption }: PlateProps) {
  return (
    <figure className="m-0">
      <picture>
        <source media={DARK} srcSet={source(locale, base, "dark")} />
        <img
          src={source(locale, base, "light")}
          alt={alt}
          {...ILLUSTRATIONS[base]}
          loading="lazy"
          className={`${STANDS_OUT} w-[min(100vw-3rem,48rem)]`}
        />
      </picture>
      <figcaption className={CAPTION}>{caption}</figcaption>
    </figure>
  );
}

/**
 * The homepage's first picture: the app on three devices in a row, wider than
 * the text column where the window has the room. On a phone the row would be
 * too small to read, so it gets the tablet and the phone alone.
 */
export function HeroPlate({ locale, alt, caption }: { locale: Locale; alt: string; caption: string }) {
  return (
    <figure className="m-0">
      <picture>
        <source
          media={`${NARROW} and ${DARK}`}
          srcSet={source(locale, "hero-narrow", "dark")}
          width={1370}
          height={910}
        />
        <source media={NARROW} srcSet={source(locale, "hero-narrow", "light")} width={1370} height={910} />
        <source media={DARK} srcSet={source(locale, "hero", "dark")} />
        <img
          src={source(locale, "hero", "light")}
          alt={alt}
          width={2738}
          height={910}
          fetchPriority="high"
          className={`${STANDS_OUT} w-[min(100vw-3rem,70rem)]`}
        />
      </picture>
      <figcaption className={CAPTION}>{caption}</figcaption>
    </figure>
  );
}
