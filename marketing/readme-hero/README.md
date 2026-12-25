# README hero

`hero-light.webp` and `hero-dark.webp` open the repository's three READMEs. A
computer, an iPad and an Android phone stand about like furniture, and people
from Hugh Thomson's 1894 *Pride and Prejudice* make themselves at home among
them. Both images are transparent and carry no words, so they sit on any page
color and in any language.

`./render.sh` draws both from `hero.html` and `assets/`. It needs Chrome and
`cwebp`. The devices' outlines and the floor are drawn in code, in the manner
of the plates.

## The figures

Cut out of plates in Project Gutenberg's
[no. 1342](https://www.gutenberg.org/ebooks/1342). Thomson died in 1920; the
drawings are in the public domain.

| File | Plate | In the hero |
| --- | --- | --- |
| `lady.webp` | "Covering a screen" (`i_074_a`) | Puts a cover on the shelf |
| `darcy.webp` | Darcy at the door (`i_250_a`) | Leans on the iPad |
| `bennet.webp` | "Lizzy, my dear, I want to speak to you" (`i_451_a`) | Looks out from behind the phone, which is answering a question about her |

## The screens

Real captures of the app, scaled and otherwise unretouched, taken on 2026-12-26
from development builds of the source after v0.7.2. The phone's camera and all
frames are drawn by `hero.html`.

- `mac-{light,dark}.webp`: the shelf in an isolated instance on macOS, 1060 x
  770 at 2x, filled with public-domain books from Project Gutenberg. 羅生門 and
  紅樓夢 were imported without Gutenberg's placeholder covers, so the app drew
  its own.
- `ipad.webp`: iPad Pro 11-inch simulator, chapter I, Literata on Warm. The
  dark hero uses it too. Gutenberg's current EPUB lacks its plates, so they
  were put back from the book's HTML edition before importing.
- `android-{light,dark}.webp`: Pixel 7 emulator, Android 16. The question was
  asked once, and the answer is the model's own (DeepSeek V4.1 Flash).

Encode a capture with `cwebp -near_lossless 60`: lossy WebP shifts the flat page
colors.
