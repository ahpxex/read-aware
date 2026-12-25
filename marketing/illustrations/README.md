# Illustrations

The pictures that open the READMEs, the website and its link previews: real
screens of the app, standing about like furniture among people from Hugh
Thomson's 1894 *Pride and Prejudice*. They are transparent and, apart from the
link preview, carry no words of their own, so they sit on any page color and in
any language.

`./render.sh` draws all of them from `picture.html` and `assets/` into
`apps/landing/public/illustrations`, and the link preview into
`apps/landing/public/og.jpg`. It needs Chrome, `cwebp` and ImageMagick. The
devices' outlines and the floor are drawn in code, in the manner of the plates.
To look at one while working on it, open `picture.html#reader-dark`.

After drawing them again, bump the version in the website's addresses:
`ILLUSTRATION_VERSION` in `apps/landing/src/components/Plate.tsx`, and
`HERO_PRELOADS` and `OG_IMAGE` in `apps/landing/scripts/prerender.mjs`.

| Scene | Where |
| --- | --- |
| `hero` | READMEs, homepage |
| `hero-narrow` | Homepage on a phone |
| `library` | Pages about the library: Calibre, KOReader, comics, open source |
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
| `bennet.webp` | "Lizzy, my dear, I want to speak to you" (`i_451_a`) | Looks out from behind the phone, which is answering a question about her |
| `reading.webp` | "Reading Jane's Letters" (`i_003`) | Reads beside the reader |
| `mr-bennet.webp`, `elizabeth.webp` | "But now it comes out" (`i_471_a`) | Talk across the agent's answer |
| `scales.webp` | A lady with a pair of scales (`i_282_a`) | Weighs up the plugins |
| `post.webp` | "The Post" (`i_388_a`) | Rides from the phone to the iPad |

## The screens

Real captures of the app, scaled and otherwise unretouched, taken on 2026-12-26
from development builds of the source after v0.7.2. The phone's camera and all
frames are drawn by `picture.html`. The books are public-domain ones from
Project Gutenberg. 羅生門 and 紅樓夢 were imported without Gutenberg's
placeholder covers, so the app drew its own. Gutenberg's current EPUB of *Pride
and Prejudice* lacks its plates, so they were put back from the book's HTML
edition before importing.

- `mac-{light,dark}.webp`: the shelf in an isolated instance on macOS, 1060 x
  770 at 2x.
- `ipad-{light,dark}.webp`: iPad Pro 11-inch simulator, chapter I, Literata.
- `sync-ipad-{light,dark}.webp`, `sync-iphone-{light,dark}.webp`: iPad Pro 11-inch
  and iPhone 17 Pro simulators at the same page, its first sentence highlighted on
  each. The two were set up alike by hand, not synced.
- `android-{light,dark}.webp`: Pixel 7 emulator, Android 16.
- `reader-{light,dark}.webp`, `agent-{light,dark}.webp`,
  `plugins-{light,dark}.webp`: isolated instances on macOS, 600 x 640 at 2x. The
  reader is in Sentence Reader on the opening sentence, Literata, one page at a
  time; the plugins are the built-in ones of a fresh profile.

Page colors are Light and Dark, never the app's default Warm: the website and
GitHub are white or dark, and a warm page looks yellow between them.

Both questions were asked once, and the answers are the model's own (DeepSeek
V4.1 Flash).

Encode a capture with `cwebp -near_lossless 60`: lossy WebP shifts the flat page
colors.
