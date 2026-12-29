# Illustrations

The pictures that open the READMEs, the website and its link previews: real
screens of the app, standing about like furniture among people from Hugh
Thomson's 1894 *Pride and Prejudice*. They are transparent and, apart from the
link preview, carry no words of their own, so they sit on any page color and in
any language.

Every language of the website has its own set, with its own books in it: the
works its readers grew up with, no two set alike. `capture/scenes.ts` says which
page stands on which screen, `capture/shelves.ts` what is on each shelf.

`./render.sh` draws all of them from `picture.html`, `assets/` and the captured
screens into `apps/landing/public/illustrations/<language>`, and the link
preview into `apps/landing/public/og.jpg`; `SCENES="hero" ./render.sh ja` draws
one. It needs Chrome, `cwebp` and ImageMagick. The devices' outlines and the
floor are drawn in code, in the manner of the plates. To look at one while
working on it, open `picture.html?screens=file:///…/raw/ja#reader-dark`.

After drawing them again, bump the version in the website's addresses:
`ILLUSTRATION_VERSION` in `apps/landing/src/components/Plate.tsx`, and
`heroPreloads` and `OG_IMAGE` in `apps/landing/scripts/prerender.mjs`.

| Scene | Where |
| --- | --- |
| `hero` | READMEs, homepage |
| `hero-narrow` | Homepage on a phone |
| `library` | Pages about the library: Calibre, KOReader, comics, open source (English, Chinese and Japanese) |
| `reader` | READMEs, homepage, pages about reading |
| `memory` | READMEs, homepage, the page about AI |
| `plugins` | Homepage |
| `sync` | Homepage |
| `og` | Link previews |

## The figures

Cut out of plates in Project Gutenberg's
[no. 1342](https://www.gutenberg.org/ebooks/1342). Thomson died in 1920; the
drawings are in the public domain.

| File | Plate | In the picture |
| --- | --- | --- |
| `lady.webp` | "Covering a screen" (`i_074_a`) | Puts a cover on the shelf |
| `darcy.webp` | Darcy at the door (`i_250_a`) | Leans on the iPad |
| `bennet.webp` | "Lizzy, my dear, I want to speak to you" (`i_451_a`) | Looks out from behind the phone |
| `reading.webp` | "Reading Jane's Letters" (`i_003`) | Reads beside the reader |
| `mr-bennet.webp`, `elizabeth.webp` | "But now it comes out" (`i_471_a`) | Talk across the agent's answer |
| `scales.webp` | A lady with a pair of scales (`i_282_a`) | Weighs up the plugins |
| `post.webp` | "The Post" (`i_388_a`) | Rides from the phone to the iPad |

## The screens

Real captures of the app, scaled and otherwise unretouched. The phone's camera
and all frames are drawn by `picture.html`. They are too large for the
repository and live in `~/Documents/readaware-illustrations/raw/<language>`
(`READAWARE_PICTURES_DIR` names another place). To take them again:

```sh
cd marketing/illustrations/capture
bun art.ts                      # downloads the pictures that are missing
bun capture.ts shelf ja ko      # <screen> <language>…
DEEPSEEK_API_KEY=… bun capture.ts agent ja
```

| Screen | On | Shows |
| --- | --- | --- |
| `shelf` | The Mac app, 1060 x 770 | 18 books of that language |
| `tablet` | iPad Pro 11-inch simulator | A page set as only that work is: in columns, in the shape of a mouse's tail, under an engraving, without a word |
| `phone` | Pixel 7 emulator, Android 16 | A poem |
| `reader` | The Mac app, 600 x 640 | Sentence Reader, on the work the language's preview in Settings → Reading quotes where it has one of its own |
| `sync-tablet`, `sync-phone` | iPad and iPhone simulators | The same sentence of a famous opening highlighted on both. The two are set up alike, not synced |
| `agent` | The Mac app, 600 x 640 | What the model answers about that shelf, in its own words (DeepSeek Flash) |
| `plugins` | The Mac app, 600 x 640 | The built-in plugins of a fresh profile |

Each runs in an isolated instance with nothing in it but the made books. The
simulators need the app built first (`prepareIos` and `prepareAndroid` in
`apps/desktop/e2e/mobile.ts`), and the Mac the one of `readaware.ts`.

Page colors are Light and Dark, never Paper: the website and GitHub are white or
dark, and a warm page looks yellow between them. Where a paragraph's first line
is set in, WebKit's `text-wrap: pretty` sometimes leaves a word alone on a line;
a page where it does so is set without the indent, or a size apart.

### The texts and covers

`capture/books.ts` builds the EPUBs from public-domain texts of Project
Gutenberg, Wikisource and Aozora Bunko; what was downloaded stays beside the
captures. Old spellings follow today's where a schoolbook would, by the lists in
that file. Four previews in Settings quote books still in copyright (王小波,
邱妙津, 三島由紀夫 and Gabriel García Márquez). The pictures quote the same words
as the app does, with the author and the title, and nothing beyond them.

The covers are the books' own old ones where Wikimedia Commons or Gutenberg's
edition has them, and `capture/covers.ts` designs the others around an old
picture or the title alone. Books still in copyright only ever get a design of
ours with the title and the author. Every picture is in the public domain or
CC0; `capture/art.ts` names each by its file on Commons and refuses any other
license.
