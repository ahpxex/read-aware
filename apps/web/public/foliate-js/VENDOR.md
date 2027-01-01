# Vendored: foliate-js

This is a pinned copy of [foliate-js](https://github.com/johnfactotum/foliate-js)
(MIT, John Factotum) — the reading engine for EPUB / MOBI / KF8 (AZW3) / FB2 / CBZ / PDF.
Plain text, single-file HTML, and `.cbr` comics are assembled app-side instead
(`features/reader/lib/text-book.ts`, `comic-archive.ts`) against the same book
contract `view.open()` accepts.

- **Source:** https://github.com/johnfactotum/foliate-js
- **Pinned commit:** `78914aef4466eb960965702401634c2cb348e9b1` (2026-05-01)
- **License:** MIT (see `LICENSE`)

## Source and generated runtime tree

The canonical engine source is TypeScript under `apps/web/foliate-js/src/`.
`bun --filter @read-aware/web build:foliate` type-checks it and emits the
browser-native ES modules in this directory. The generated top-level `*.js`
files are Git-ignored build outputs. Vite dev, Storybook, tests, and packaged
builds generate them before use; Turbo caches them with those build/test tasks.
Do not edit or commit those generated files directly.

The files below `vendor/` remain the upstream distribution artifacts: PDF.js,
zip.js, fflate, CMaps, fonts, and WASM. They have local declaration files beside
the TypeScript engine source, but are not rewritten or rebundled.

## Why the generated tree lives in `public/` (served, not bundled)

foliate-js resolves its lazily-loaded parsers and PDF.js assets at **runtime** via
relative paths and `new URL(..., import.meta.url)` (see `pdf.js`). Letting Vite bundle
it would rewrite `import.meta.url` and break asset resolution (PDF worker, cmaps, fonts).
Serving the tree statically and importing it at runtime (`import("/foliate-js/view.js")`)
keeps every relative path correct in dev, production, and the Tauri webview, and keeps
the ~5.6 MB engine out of the JS bundle (only the modules for the opened format load).

The app-facing loader lives at `apps/web/src/features/reader/lib/foliate-engine.ts`.
It imports the canonical engine contracts with type-only imports; it does not
maintain a separate handwritten approximation of the engine API.

The engine now uses full TypeScript strict mode. Its checked build also rejects
explicit/contextual `any`, unsafe double assertions, and suppression comments.
`check:foliate` checks the sources without requiring or writing generated JS. See
`apps/web/foliate-js/README.md` for build/watch and native regression commands.

## What was changed from upstream

- Removed the demo (`reader.js`, `reader.html`, `ui/`), tests, and build/lint config.
- Removed `vendor/pdfjs/*.map` sourcemaps (~7.4 MB, runtime-unneeded).
- **PDF.js compatibility patch:** replaced PDF.js 5.5.207's modern
  `build/pdf*.mjs` files with the matching official `legacy/build/pdf*.mjs`
  files. The modern build requires JavaScript APIs that are not yet available
  in Tauri's macOS WKWebView (notably `Map.prototype.getOrInsertComputed`),
  while Mozilla's legacy build exposes the same API with its supported
  compatibility layer. Also vendored PDF.js's `wasm/` assets and configured
  `wasmUrl` in `pdf.js` so image decoders do not depend on missing runtime
  files. The layer stylesheets follow the runtime: `text_layer_builder.css` and
  `annotation_layer_builder.css` are the same rules cut from the legacy
  build's `legacy/web/pdf_viewer.css`, where they are flattened. The modern
  ones are written with CSS nesting, which Chrome before 112 (the frozen
  system WebView of Android e-readers and tablets without Google Play) drops
  rule by rule; the text layer then painted the page's whole text over the
  page (issue #59). `bun run vendor:pdfjs-css` regenerates both from the
  pinned `pdfjs-dist` (selected by selector, not by line), a test fails when
  they drift, and `check:engine` rejects CSS nesting anywhere the foliate
  runtime ships it. Re-apply all three changes after any upstream update.
- **`search.js` — linear folded search:** upstream's case/accent-insensitive
  search compared every grapheme window through `Intl.Collator`, one string
  allocation and one comparison per position, which took minutes on a
  book-length section. The engine now folds the text once (NFKD, marks dropped
  when accents do not matter, lower-cased when case does not matter, whitespace
  runs collapsed, format characters transparent) with a per-unit map back to
  source offsets, scans with `indexOf`, and confirms each candidate covers whole
  source code points on grapheme or word boundaries. Exact (`variant`) search
  keeps upstream's substring scan. Semantics are pinned by
  `tests/foliate-search.test.ts`.
- **`pdf.js` — local PDF experience patches:** each page section exposes a
  lightweight `getText()` path for on-device AI/search extraction without
  rendering a canvas; page ids are stable `page:N` locators; cover generation
  reuses already-rendered reader canvases, otherwise renders bounded thumbnails
  under a fixed time budget, and skips up to four blank leading leaves. The
  existing PDF.js range transport is intentionally preserved so desktop can
  feed it native file slices instead of copying an entire large PDF into the
  webview. Re-apply these changes after any upstream update.
- **`paginator.js` — local patch:** added `#container::-webkit-scrollbar*` rules
  to the paginator's (closed) shadow-root `<style>` so the scroll-mode scrollbar
  matches the app's hairline style. The scroller is sealed in a `mode: 'closed'`
  shadow root, so app-level CSS cannot reach it and forcing the root open would
  need a brittle global `attachShadow` monkey-patch; styling it at the source is
  the clean fix. The rules read the app's `--ra-scrollbar-*` tokens (which
  inherit across the shadow boundary) with standalone fallbacks. Re-apply this
  after any upstream update.
- **`paginator.js` — flat shadow stylesheet:** upstream nests the vertical-text
  and portrait column caps inside `#top` (`&.vertical`, `@container` with `&`).
  The shadow stylesheet reaches the webview verbatim, and Chrome before 112
  drops nested rules: portrait views paired pages and vertical books took the
  horizontal spread (issue #59). The same rules are written as flat `#top` /
  `#top.vertical` selectors; `check:engine` rejects nesting in shipped engine
  stylesheets. Re-apply after any upstream update.
- **`fixed-layout.js` — local patch:** made the fixed-layout renderer honor
  ReadAware's `flow` and `max-column-count` attributes. `scrolled` uses a
  fit-width, single-page native scroller with bounded page crossing;
  `max-column-count=1` builds single-page spreads and `=2` builds paired
  spreads. The public `setLayout()` applies both values atomically before first
  navigation, avoiding WebKit custom-element reaction races, and a `rendered`
  event lets the app defer cover work until the visible PDF page is painted.
  This is what makes PDF scroll/single/double modes real rather than changing a
  setting that the upstream renderer ignores. Re-apply after any upstream update.
- **`pdf.js` / `fixed-layout.js` — page colors:** a PDF page is a canvas, so
  the reader's palette (which reaches reflowable books as injected CSS) had no
  way in and every fixed-layout book stayed on white paper inside a dark app.
  A light palette now goes in as `render({ background })`, which fills the
  canvas before the page is drawn — a lossless paper tint. A dark palette needs
  the page's tonal range remapped instead (black ink cannot be painted onto a
  dark sheet), and that is done with **composite operations**, not a filter.
  Every filter route fails on macOS WKWebView, each quietly: canvas `ctx.filter`
  does not run at all there (neither PDF.js's `render({ pageColors })` SVG
  filter nor shorthand functions), and the same filter on the canvas *element*
  via CSS runs until the canvas is large — scroll mode at fit-width times a
  Retina pixel ratio is past WebKit's filter-region limit, so the output comes
  back empty and the page disappears into the background color. All observed
  against the running desktop app. A pixel loop works everywhere but costs
  ~330ms on a 7.5-megapixel page; four composite fills (saturation → difference
  → multiply → lighter) land the same endpoints on the GPU.
  `FixedLayout.setPageColors()` holds the choice, threads it through `onZoom`,
  and invalidates each frame's cached scale so a palette change redraws. Policy
  (which form for which palette) lives in the app; the engine only does what it
  is told. Re-apply after any upstream update.
- **`fixed-layout.js` — annotation overlays:** the upstream renderer never
  creates an overlayer (`getContents()` carried a `TODO: index, overlayer`), so
  highlights, underlines, and notes were impossible on any fixed-layout book —
  PDFs included. Each frame now owns an overlay box that mirrors the iframe's
  geometry (mirroring its CSS scale, so ranges measured inside the iframe land
  on the right pixels), dispatches `create-overlayer`, and reports
  `{ doc, index, overlayer }` from `getContents()`. A lazily rendered page (PDF)
  gets its overlayer after the render, and re-renders — zoom, resize — rebuild
  it, because re-rendering discards the DOM the stored ranges pointed into.
  Re-apply after any upstream update.
- **`pdf.js` — text layer rebuild:** `TextLayer.render()` appends, and foliate
  re-renders on every zoom, so text layers stacked up: text selected twice over
  and, worse, the DOM shape a stored CFI was measured against stopped being
  reproducible. The text and annotation layers are now cleared before each
  render. Re-apply after any upstream update.
- **`view.js` — `relocate` carries the renderer's `reason`:** the paginator
  labels every relocation (`page`, `snap`, `scroll` for real navigation;
  `anchor` for a re-layout; `navigation` / `selection` for programmatic jumps),
  but `#onRelocate` consumed the label and emitted a bare location. Without it
  the app could only guess "did the reader move?" from a page/CFI delta — and a
  re-layout (soft keyboard, rotation, font-size change) moves the visible range
  too, so it read as a page turn and dismissed the reader chrome. The emitted
  detail now spreads `reason` alongside the location; `lastLocation` itself is
  left a pure location. Re-apply after any upstream update.
- **`view.js` / `overlayer.js` — independent render identity:** annotations may
  provide an `overlayKey` distinct from their CFI `value`, while hit testing
  still reports the CFI. This lets ReadAware's navigator focus layer coexist
  with a saved mark on the exact same sentence. Re-apply after any upstream
  update.
- **`fixed-layout.js` / `view.js` — continuous scroll, spread cache, and
  prerender:** upstream tore down every iframe on navigation (`#showSpread`
  began with `replaceChildren()`), so a PDF paid an iframe boot, a canvas
  raster, and a text layer on every page turn — and its "scrolled" flow was
  still one page at a time. Two rebuilt flows now share one frame model:
  - **Scrolled flow is a real continuous stack.** Every page owns a
    correctly-sized placeholder slot (arithmetically tracked — `offsetTop` is
    not dependable across a shadow boundary), so the scrollbar and jump
    targets are honest for the whole document; slots near the viewport hold
    live rendered frames (promote ~2.5 viewports ahead / 1.5 behind, demote
    beyond ~5/3), the reading position is derived from the scroll position
    (binary search, trailing-`setTimeout` throttled — never rAF, which
    WKWebView suspends entirely while the window is occluded), and
    `next()`/`prev()` scroll page-by-page.
  - **Paged flows keep a spread cache.** Frames stay alive per spread hidden
    via `visibility` (compositor layers survive, so revealing cannot flash),
    neighbors prerender after the visible page settles (ahead 2 / behind 1),
    and an LRU evicts beyond 10 live spreads. Books at or under 12 spreads
    render completely and stay resident — budgets sized against Retina-scale
    canvas memory (~12–17 MB per page).
  Contract changes: `load` is dispatched when a spread is SHOWN (paged;
  repeatedly for a cached document) or when a stack frame is created
  (scrolled), never by paged preloading — per-document listeners must dedupe.
  `view.js` guards its link handling/cursor autohide with a per-document
  WeakSet, replaces the overlayer hit-test click listener per document
  instead of stacking one per re-render, and the app's reader guards
  `attachDocListeners` the same way. `getContents()` returns the page being
  read first (consumers index `[0]`), followed by other live frames so
  annotation edits reach warm pages. Re-apply after any upstream update.
- **`pdf.js` — demand-driven data supply, cancellable renders, raster
  budget:** every PDF.js range request crosses the Tauri IPC bridge to a disk
  read, and PDF.js's HTTP-era defaults (64 KiB chunks + an eager background
  fetch of the entire file) turned a 175 MB scan into thousands of serialized
  bridge round-trips that starved the visible page's own fetches — the
  first page took >30 s to appear. `getDocument` now runs with
  `disableAutoFetch`, `disableStream`, and a 1 MiB `rangeChunkSize`
  (first page ≈ 0.9 s on the same book). `render()` accepts an
  `AbortSignal` (cancels the PDF.js render task and the text layer;
  throws a recognizable `RenderCancelledError`), and the raster scale is
  capped by a 12-megapixel canvas budget with the document transform
  generalized from `1/devicePixelRatio` to `zoom/rasterScale` — pixel-exact
  at normal window sizes, bounded on huge ones. The fixed-layout renderer's
  bookkeeping is success-based (a cancelled or failed render stays
  retryable; two strikes per scale stop a hopeless page from spinning), and
  its scrolled flow drains work through a single priority loop — nearest
  page first, re-picked after every await, renders of pages the reader
  scrolled away from cancelled — instead of restarting a chain per scroll
  tick. Creation races are settled explicitly: a stack page demoted while
  its iframe was still loading discards itself (never resurrects as an
  untracked orphan), and a paged spread evicted mid-creation re-registers.
  Re-apply after any upstream update.
- **`view.js` / `progress.js` — deferred, parallel TOC progress:** upstream's
  `TOCProgress.init` awaited `splitTOCHref` serially per flattened TOC entry,
  and `View.open` awaited both inits before creating the renderer. For PDFs
  each entry costs worker round-trips (`getDestination` + `getPageIndex`), so
  a 15 MB book with a large outline stalled for seconds before first paint.
  Entries now resolve in parallel (a failed entry drops out instead of
  failing the index), init runs off the open critical path, and once ready
  the last relocation is re-announced (reason `anchor`) so chapter labels
  and the TOC highlight fill themselves in. Re-apply after any upstream
  update.
- **`fixed-layout.js` — stack build without layout thrash:** sizing each of
  thousands of slots read `clientWidth` per slot (a forced reflow of an
  ever-growing flex container — O(n²): 9 s of a 3,246-page book's open time,
  measured) and appended them one by one. Batch passes read the width once
  and the build lands in a single `DocumentFragment` insertion (38 ms for
  the same book). Re-apply after any upstream update.
- **`pdf.js` — occlusion-proof cover extraction:** import-time PDF covers
  render with `intent: "print"`. Display-intent rendering paces itself with
  `requestAnimationFrame`, which WKWebView suspends entirely while the window
  is occluded — drag a batch of PDFs in and switch away, and every cover
  silently timed out against its 2.5 s budget, leaving the shelf coverless
  until each book's first open. Re-apply after any upstream update.
- **`paginator.js` — document-less views are a no-op:** `View.render()` and
  `View.expand()` return early when the iframe has no document. A typography
  attribute change (`max-inline-size` re-renders explicitly) or a resize that
  lands between two books — the previous view's iframe already torn down,
  the next not yet loaded — used to throw `null is not an object
  (evaluating 'doc.documentElement')` as an uncaught error; the load path
  renders the new document itself once it exists. Re-apply after any
  upstream update.
- **`mobi.js` — tolerant href resolution + `getSectionHref`:** `resolveHref` /
  `splitTOCHref` (MOBI 6 and KF8) return "unresolved" for hrefs that are not
  `filepos:` / `kindle:pos:` links instead of throwing `null is not an object`
  out of an async resolver — a synthesized or foreign TOC entry used to surface
  as an unhandled rejection per entry. Both book classes gain
  `getSectionHref(index)`, a navigable href for a section (a real `filepos`
  anchor inside it / its first fragment), which the app's TOC synthesis uses
  to add entries for books whose nav covers too little of the spine.
  Re-apply after any upstream update.
- **Strict migration and lifecycle corrections:** source modules now separate
  EPUB metadata/resources/media, MOBI binary/MOBI6/KF8 parsing, PDF transport
  and metadata, paginator geometry/document ownership, and View orchestration.
  CFI element-boundary and logical-text offsets, viewport-sized scroll turns,
  async navigation, directory batches, concurrent resource loads, failed range
  reads, and close/reopen races have focused regression coverage. The PDF range
  transport uses the SDK's subclass extension point, not runtime method
  replacement. Footnotes handle Element and Range anchors; media highlighting
  awaits navigation and is cancelled on close.
- **Application ownership and directory marks:** the app consumes the engine's
  real asynchronous contracts, resolves chapter marks off the first-paint path,
  and shares parser lifetimes explicitly with background extraction. These are
  source-level changes, not prototype patches or global DOM interception.
- **Reflowable artwork sizing:** `paginator-media.ts` recognizes image-only
  documents without removing CFI nodes, allowing the application's reader CSS
  to neutralize cover-layout tables and whitespace spacers. Horizontal paginated
  images reserve their own margins and ancestor spacing within the actual page
  height; style/font changes recalculate that limit. This prevents SVG covers
  splitting into a second column and table-wrapped covers leaving empty frames.
  `tests/runtime/foliate-media-regressions.ts` covers both structures, ordinary
  illustrations/data tables, typography, resizing, and all three reading flows
  in native WebKit. Re-apply after any upstream update.
- **Scrolled anchors near section ends:** `paginator.ts` and `paginator-view.ts`
  provide temporary trailing scroll room when a chapter, search result, or CFI
  target would otherwise be prevented from reaching the viewport start by the
  source file's end. The space stays outside the document and measured content extent,
  preserving CFIs and next-section navigation. Fraction navigation and paginated
  layout retire it. Native paginator regressions cover horizontal/vertical
  alignment, repeated layout, end navigation, section turns, and flow changes.
  Re-apply after any upstream update.
- **Independent TOC chapters:** the reader supplies its existing resolved
  chapter starts to the paginator before first navigation. `paginator-chapters.ts`
  keeps source-document ranges; `paginator-view.ts` clips and translates each
  chapter into its own scroll/pagination surface, together with its annotation
  layer. The iframe retains the original DOM and source coordinates, so CFIs,
  highlights, links and source-weighted progress remain stable. Adjacent turns
  visit in-file chapters before crossing spine files, including chapters that
  continue in another file. Nested TOC subsections stay within their chapter.
  `tests/runtime/foliate-chapter-regressions.ts` covers all three reading modes,
  LTR/RTL/vertical text, forward/backward turns, CFI restoration, annotation
  alignment, fractions, resizing and mode changes in native WebKit. Re-apply
  after any upstream update.
- **Continuous scroll chapters across spine files, as a resident window:** in
  scrolled flow one TOC chapter reads as a single scroll surface across its
  linear source files, without rewriting DOM paths or merging publisher
  stylesheets, but only a window of those files is resident. Navigation shows
  the target source as soon as it is anchored (the navigation promise resolves
  then); neighbours are loaded when the viewport comes within two viewports of
  a resident edge and released again once more than three viewports away.
  Window changes keep the active document's on-screen position exactly and
  refresh the reading anchor, so nothing the reader is looking at moves. A file
  whose TOC target is its very start is known to begin a chapter without
  loading; element-anchored starts are probed and released. Only the chapter's
  real outer edges receive reader margins; a resident edge with sources still
  to load has none. `hasPendingContent(dir)` reports such an edge (the host's
  scroll-edge helper consults it), page turns at that edge load the next source
  instead of leaving the chapter, and `whenChapterSettled()` resolves once the
  window around the viewport is satisfied. A failed continuation keeps its edge
  open and is retried by the next page turn or navigation into the chapter;
  superseding navigation and close release pending and resident sources.
  Scrolling across a source seam updates the active CFI without reloading or
  turning a page; visible text includes all intersecting resident ranges.
  Styles, relayout and annotation layers apply to every resident part.
  A turn with nowhere to go — past the last page or before the first, whether
  from `next()`/`prev()` or a touch swipe's snap — dispatches `edge` with
  `{ dir, context }`, so the host can treat pushing past the end as finishing
  the book without duplicating the swipe gesture.
  `tests/runtime/foliate-scroll-chapter-regressions.ts` covers prefetch and
  release while reading, position stability across window changes, restoring
  released sources, multi-source bookmarks, source leases, failure/retry,
  resize during loading, supersession and close. Paginated flow retains its
  source-page behavior. Re-apply after any upstream update.
- **Suspend native scrolling across chapter transitions:** `suspendScroll()`
  temporarily retires the scroll container's native momentum layer and consumes
  wheel events until its idempotent release callback runs. Automatic relayout
  waits until release so removing the scrollbar cannot restore a stale anchor
  before the adjacent-chapter navigation. The host holds it
  from the outgoing fade through chapter navigation, including failure paths.
  This addresses a macOS WebKit failure observed with physical trackpad input:
  the on-screen chapter remained blank while DOM ranges and native WebView
  snapshots contained text; resetting the outer scroll layer restored it.
  The scroll-chapter runtime suite covers nested holds, wheel input, and crossing
  the edge before the debounced reading position has caught up; the
  reader-pagination hook test covers release on success and failure. Physical
  multi-chapter scrolling is needed in addition to scripted DOM scroll checks.
  Re-apply after any upstream update.
- **Host content among the text (insets):** `insets.ts` defines
  `<foliate-inset>`, an element whose content lives in an open shadow tree, so
  the document's text, ranges and tree walkers do not see it. `epubcfi.ts`
  leaves insets out when it counts nodes, so a CFI is the same with them and
  without them, and `paginator-geometry.ts` leaves them out of the visible range
  and of an anchor's rectangle (a floated inset can start on a later page than
  its paragraph). `Paginator.updateInsets(change)` runs a change to them, lays
  the affected sections out again and restores the reading position; `atRest`
  tells whether the page is being turned or scrolled. `Overlayer.setLayer(key,
  draw)` keeps drawings that belong to no annotation, redraws them with the rest
  and leaves them out of hit testing.
  `tests/runtime/page-content-regressions.ts` covers every writing direction,
  flow and placement; `tests/foliate-cfi.test.ts` the CFIs. Re-apply after any
  upstream update.
- `vendor/` remains the pinned upstream distribution artifacts (including the
  official legacy PDF.js replacement described above), but for one patch.
- **`vendor/pdfjs/pdf.worker.mjs` — a page that is not in the file:** PDF.js gave
  up on the page tree at the first kid that is no dictionary, so one lost object
  took every page behind it along (`getPageDict`), and the walk it repairs a wrong
  `/Count` with stopped there (`getAllPageDicts`). Such a kid now counts as one
  page, whose own request fails, and the pages behind it keep their numbers
  (`getPageIndex` counts the same way). Marked `READAWARE` in the file;
  `test:runtime messy-format-kinds --only="pdf lostPage"` fails without it.

## Updating

Re-clone upstream at the desired commit, port the top-level `*.js` changes (minus
the demo/config) into `apps/web/foliate-js/src/*.ts`, and copy `vendor/`. Replace
the PDF.js modern build with the same version's official legacy build, include
its `wasm/` assets, drop the `.map` files, bump `pdfjs-dist` in
`apps/web/package.json` to the same version and run `bun run vendor:pdfjs-css`,
and reapply the ReadAware patches above. Then run
`bun --filter @read-aware/web build:foliate` and update the pinned commit above.
