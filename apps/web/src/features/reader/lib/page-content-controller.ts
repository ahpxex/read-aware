/**
 * Keeps the chosen page contents on the pages of the open book: asks their
 * plugins for the paragraphs the reader is at and a little ahead, remembers
 * the answers while the book is open, and sets them into the text when the
 * page is at rest.
 */
import type { PluginPageNote, PluginPagePlacement, PluginPageRequest, RegisteredPageContent } from "@/features/plugins";
import type { ReaderPageLayout } from "@/features/settings";
import { createLogger } from "@/platform/logger";
import type { FoliateContent, FoliateView } from "./foliate-engine";
import { sideOf } from "./page-content-choice";
import { isInsetRetry, placeInset, type InsetPlace, type InsetShows, type PlacedInset } from "./page-content-inset";
import { drawWordsAbove, type PlacedWord } from "./page-content-words";
import { pagePassages, passageRange, type Passage, type PassageText } from "./page-passages";

const log = createLogger("page-content");

const BATCH_CHARS = 1_200;
const BATCH_PASSAGES = 8;
const OPEN_REQUESTS = 2;
/** How far past the visible text is asked for: about two more screens, whatever a screen holds. */
const LEAST_AHEAD = 1_200;
const MOST_AHEAD = 4_000;
/** How soon a page in motion is looked at again. */
const REST_CHECK_MS = 120;

export type ShownPageContent = { content: RegisteredPageContent; placement: PluginPagePlacement };
type SideLayout = Pick<ReaderPageLayout, "side" | "verticalSide">;

export type PageContentFailure = { error: unknown; retry: () => void };

/** What became of the contents asked for, by content. */
export type PageContentReport = {
  /** What failed last; empty when nothing did. */
  failures: ReadonlyMap<string, PageContentFailure>;
  /** The contents whose plugin has nothing to say about this page or the next. */
  nothingHere: ReadonlySet<string>;
};

type Entry = {
  /** Absent until answered; null when there is nothing to say about the passage. */
  note?: PluginPageNote | null;
  /** The registration and revision the note is of; another one asks again and shows this meanwhile. */
  version?: object;
  asking?: boolean;
};
type Source = {
  content: RegisteredPageContent;
  version: object;
  entries: Map<string, Entry>;
  open: number;
  failure?: { error: unknown; passage: string };
};
type Placed = PlacedInset & { signature: string; shows: unknown };
type Page = { passages: Passage[]; placed: Map<string, Placed>; words: Map<string, string> };

type Options = {
  view: FoliateView;
  book: PluginPageRequest["book"];
  /** The language found for the whole book, for passages that declare none. */
  language?(): string | undefined;
  /** The reader's words for a failure on the page, and for asking again when that can help. */
  describe(error: unknown): { message: string; retry: string | null };
  onStatus(status: PageContentReport): void;
};

/** A renderer that lays text out; pages that are pictures have no room for content. */
function textRenderer(view: FoliateView) {
  const { renderer } = view;
  return renderer && "updateInsets" in renderer ? renderer : null;
}

export type PageContentController = ReturnType<typeof createPageContentController>;

export function createPageContentController({ view, book, language: ofBook, describe, onStatus }: Options) {
  let shown: ShownPageContent[] = [];
  let sides: SideLayout = { side: null, verticalSide: null };
  let closed = false;
  let active = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const sources = new Map<string, Source>();
  const pages = new WeakMap<Document, Page>();
  /** The passages of a section that is not on the page yet, read ahead of the turn into it. */
  const upcoming = new Map<number, PassageText[] | "loading">();

  const pageOf = (doc: Document): Page => {
    let page = pages.get(doc);
    if (!page) pages.set(doc, (page = { passages: pagePassages(doc), placed: new Map(), words: new Map() }));
    return page;
  };

  let nothingHere: ReadonlySet<string> = new Set();
  const report = () =>
    onStatus({
      failures: new Map(
        [...sources].flatMap(([key, { failure }]) =>
          failure && shown.some(({ content }) => content.key === key)
            ? [[key, { error: failure.error, retry: () => retry(key) }] as const]
            : [],
        ),
      ),
      nothingHere,
    });
  /** Tell when a content came to have nothing for the passages at hand, or no longer has nothing. */
  function reportNothing(passages: readonly PassageText[]) {
    const next = new Set(
      shown.flatMap(({ content: { key } }) => {
        const { entries, version } = sources.get(key)!;
        return passages.every(({ text }) => {
          const entry = entries.get(text);
          return entry?.version === version && !entry.note;
        })
          ? [key]
          : [];
      }),
    );
    if (next.size === nothingHere.size && [...next].every((key) => nothingHere.has(key))) return;
    nothingHere = next;
    report();
  }

  // ── On the page ──────────────────────────────────────────────────────────

  const isVertical = (doc: Document) =>
    doc.defaultView?.getComputedStyle(doc.body).writingMode.startsWith("vertical") ?? false;

  const showsOf = (source: Source, passage: Passage, announced: { failure: boolean }): InsetShows | null => {
    const entry = source.entries.get(passage.text);
    if (entry?.note) return { state: "note", note: entry.note };
    if (source.failure?.passage === passage.text && !announced.failure) {
      announced.failure = true;
      return { state: "failed", ...describe(source.failure.error) };
    }
    // Words found here and there say nothing about most paragraphs: no sign is owed there.
    return entry?.asking && !source.content.placements.includes("above") ? { state: "pending" } : null;
  };

  /** What `doc` has to be changed by to show what is known now; nothing when it shows it. */
  function changesTo(doc: Document): (() => void)[] {
    const page = pages.get(doc);
    if (!page && !shown.length) return [];
    const { passages, placed } = page ?? pageOf(doc);
    const changes: (() => void)[] = [];
    const root = doc.documentElement;
    const attribute = (name: string, value: string | null) => {
      if (root.getAttribute(name) === value) return;
      changes.push(() => (value === null ? root.removeAttribute(name) : root.setAttribute(name, value)));
    };
    const wanted = shown.map(({ placement }) => sideOf(placement)).find(Boolean) ?? null;
    const room = isVertical(doc) ? sides.verticalSide : sides.side;
    const side = wanted && room === wanted ? wanted : null;
    attribute("data-ra-side", side);
    attribute("data-ra-above", shown.some(({ placement }) => placement === "above") ? "" : null);

    const kept = new Set<string>();
    for (const { content, placement } of shown) {
      const source = sources.get(content.key)!;
      const announced = { failure: false };
      passages.forEach((passage, index) => {
        const shows = showsOf(source, passage, announced);
        if (!shows) return;
        if (
          placement === "above" &&
          shows.state !== "failed" &&
          !(shows.state === "note" && shows.note.kind === "text")
        )
          return;
        const place: InsetPlace = passage.kind === "cell" || !side || sideOf(placement) !== side ? "below" : side;
        const id = `${content.key} ${index}`;
        const signature = shows.state === "note" ? place : `${place} ${JSON.stringify(shows)}`;
        const known = shows.state === "note" ? shows.note : null;
        kept.add(id);
        const previous = placed.get(id);
        if (previous?.signature === signature && previous.shows === known) return;
        changes.push(() => {
          placed.get(id)?.remove();
          placed.set(id, { ...placeInset(passage, place, shows), signature, shows: known });
        });
      });
    }
    for (const [id, inset] of placed)
      if (!kept.has(id))
        changes.push(() => {
          inset.remove();
          placed.delete(id);
        });
    return changes;
  }

  /** Words over the text take no room in it: they are drawn, not set. */
  function drawWords({ doc, overlayer }: FoliateContent) {
    if (!overlayer || (!pages.has(doc) && !shown.length)) return;
    const { passages, words: drawn } = pageOf(doc);
    const kept = new Set<string>();
    for (const { content, placement } of shown) {
      if (placement !== "above") continue;
      const { entries } = sources.get(content.key)!;
      const placed: PlacedWord[] = [];
      for (const passage of passages) {
        const note = entries.get(passage.text)?.note;
        if (note?.kind !== "words") continue;
        for (const { start, end, text } of note.words) {
          const range = passageRange(passage, start, end);
          if (range) placed.push({ range, text, ...(note.language ? { language: note.language } : {}) });
        }
      }
      if (!placed.length) continue;
      kept.add(content.key);
      const signature = placed.map(({ text, range }) => `${text} ${range.startOffset}`).join("\n");
      if (drawn.get(content.key) === signature) continue;
      drawn.set(content.key, signature);
      overlayer.setLayer(content.key, () => drawWordsAbove(doc, placed));
    }
    for (const key of drawn.keys())
      if (!kept.has(key)) {
        overlayer.setLayer(key, null);
        drawn.delete(key);
      }
  }

  /** Bring the pages up to date, once nobody is turning them. */
  function settle() {
    clearTimeout(timer);
    timer = undefined;
    const renderer = textRenderer(view);
    if (closed || !renderer) return;
    const contents = renderer.getContents();
    const changes = contents.flatMap(({ doc }) => changesTo(doc));
    if (changes.length) {
      if (!renderer.atRest) {
        timer = setTimeout(settle, REST_CHECK_MS);
        return;
      }
      renderer.updateInsets(() => {
        for (const change of changes) change();
      });
    }
    for (const content of contents) drawWords(content);
  }
  const update = () => {
    timer ??= setTimeout(settle, 0);
  };

  // ── From the plugin ──────────────────────────────────────────────────────

  /** The text of the section after `index`, once it is known; reading it starts here. */
  function nextSection(index: number): { index: number; passages: PassageText[] } | null {
    const sections = view.book?.sections ?? [];
    let next = index + 1;
    while (sections[next]?.linear === "no") next += 1;
    const section = sections[next];
    if (!section) return null;
    const loaded = textRenderer(view)
      ?.getContents()
      .find((content) => content.index === next);
    if (loaded) return { index: next, passages: pageOf(loaded.doc).passages };
    const known = upcoming.get(next);
    if (known) return known === "loading" ? null : { index: next, passages: known };
    if (!section.createDocument) return null;
    upcoming.set(next, "loading");
    void Promise.resolve(section.createDocument()).then(
      (doc) => {
        upcoming.set(
          next,
          pagePassages(doc).map(({ text, kind, language }) => ({ text, kind, ...(language ? { language } : {}) })),
        );
        ask();
      },
      (error: unknown) => {
        // Its own opening reports what is wrong with it; its notes then come with it.
        upcoming.set(next, []);
        log.warn("Could not read ahead for page content", error);
      },
    );
    return null;
  }

  /** From the first passage on the page to about two screens further. */
  function ahead(): PassageText[] {
    const range = view.lastLocation?.range;
    const contents = textRenderer(view)?.getContents() ?? [];
    const current = contents.find(({ doc }) => doc === range?.startContainer.ownerDocument);
    if (!current || !range) return [];
    const { passages } = pageOf(current.doc);
    const before = (passage: Passage) =>
      current.doc.contains(passage.last) && range.comparePoint(passage.last, passage.last.nodeValue?.length ?? 0) < 0;
    let from = 0;
    let to = passages.length;
    while (from < to) {
      const middle = (from + to) >> 1;
      if (before(passages[middle]!)) from = middle + 1;
      else to = middle;
    }
    const wanted: PassageText[] = [];
    let visible = 0;
    let beyond = 0;
    const enough = () => beyond >= Math.min(MOST_AHEAD, Math.max(LEAST_AHEAD, 2 * visible));
    for (const passage of passages.slice(from)) {
      if (current.doc.contains(passage.first) && range.comparePoint(passage.first, 0) > 0) {
        if (enough()) return wanted;
        beyond += passage.text.length;
      } else visible += passage.text.length;
      wanted.push(passage);
    }
    for (let next = nextSection(current.index); next && !enough(); next = nextSection(next.index))
      for (const passage of next.passages) {
        if (enough()) break;
        beyond += passage.text.length;
        wanted.push(passage);
      }
    return wanted;
  }

  function ask() {
    if (closed || !active || !shown.length) return;
    const passages = ahead();
    if (!passages.length) return;
    for (const { content } of shown) {
      const source = sources.get(content.key)!;
      while (!source.failure && source.open < OPEN_REQUESTS && content.state?.enabled !== false) {
        const batch: PassageText[] = [];
        let size = 0;
        let start = -1;
        for (const [index, passage] of passages.entries()) {
          const entry = source.entries.get(passage.text);
          if (entry?.asking || entry?.version === source.version) {
            if (batch.length) break;
            continue;
          }
          if (batch.some(({ text }) => text === passage.text)) continue;
          if (batch.length && (batch.length >= BATCH_PASSAGES || size + passage.text.length > BATCH_CHARS)) break;
          if (start < 0) start = index;
          batch.push(passage);
          size += passage.text.length;
        }
        if (!batch.length) break;
        void request(source, batch, passages[start - 1]?.text);
      }
    }
    reportNothing(passages);
    update();
  }

  async function request(source: Source, batch: PassageText[], before: string | undefined): Promise<void> {
    const { content, version } = source;
    const passages = batch.map(({ text, kind, language = ofBook?.() }, index) => ({
      id: `p${index}`,
      text,
      kind,
      ...(language ? { language } : {}),
    }));
    for (const { text } of batch) source.entries.set(text, { ...source.entries.get(text), asking: true });
    source.open += 1;
    try {
      const notes = await content.provide({ book, passages, ...(before ? { before } : {}) });
      if (closed) return;
      batch.forEach(({ text }, index) =>
        source.entries.set(text, { note: notes[passages[index]!.id] ?? null, version }),
      );
    } catch (error) {
      if (closed) return;
      for (const { text } of batch) source.entries.set(text, { ...source.entries.get(text), asking: false });
      // An answer the plugin was no longer there to give is asked for again by its next registration.
      if (source.version === version && shown.some((item) => item.content.key === content.key)) {
        log.warn(`Page content "${content.key}" failed`, error);
        source.failure = { error, passage: batch[0]!.text };
        report();
      }
    } finally {
      source.open -= 1;
    }
    update();
    ask();
  }

  function retry(key: string) {
    const source = sources.get(key);
    if (!source?.failure) return;
    source.failure = undefined;
    report();
    ask();
    update();
  }

  return {
    /** What is shown and where. A content off the page keeps its notes for when it is back. */
    show(next: ShownPageContent[]) {
      const had = new Set(shown.map(({ content }) => content.key));
      shown = next;
      for (const { content } of next) {
        const source = sources.get(content.key);
        if (!source) sources.set(content.key, { content, version: {}, entries: new Map(), open: 0 });
        else if (
          source.content.provide !== content.provide ||
          source.content.state?.revision !== content.state?.revision
        ) {
          source.version = {};
          source.failure = undefined;
        }
        // Turned on again: whatever was wrong before may have been put right meanwhile.
        else if (!had.has(content.key)) source.failure = undefined;
        sources.get(content.key)!.content = content;
      }
      if (!had.size && !next.length) return;
      report();
      ask();
      update();
    },
    /** What there is room for beside the text. */
    layOut(next: SideLayout) {
      if (next.side === sides.side && next.verticalSide === sides.verticalSide) return;
      sides = { side: next.side, verticalSide: next.verticalSide };
      if (shown.length) update();
    },
    /** A section's document is here and not laid out yet: what is known goes in with the text. */
    sectionLoaded(doc: Document) {
      if (closed || !shown.length) return;
      for (const change of changesTo(doc)) change();
    },
    /** Whether someone is reading: only then are plugins asked, and given the text. */
    setActive(next: boolean) {
      if (active === next) return;
      active = next;
      ask();
    },
    /** Show again what is said in the reader's language. */
    refresh() {
      if (shown.length) update();
    },
    overlayReady: update,
    relocated: ask,
    /** Whether a tap was on a note's own button, which is then answered. */
    handleClick(event: MouseEvent): boolean {
      if (!isInsetRetry(event)) return false;
      for (const [key, source] of sources) if (source.failure) retry(key);
      return true;
    },
    close() {
      closed = true;
      clearTimeout(timer);
      onStatus({ failures: new Map(), nothingHere: new Set() });
    },
  };
}
