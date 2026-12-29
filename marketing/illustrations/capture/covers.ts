/** Draws the covers shelves.ts asks for, as 600 x 900 JPEGs in the work directory. Needs Chrome and ImageMagick. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { $ } from "bun";
import { unzipSync } from "./epub";
import { SHELVES, type Shelved } from "./shelves";
import { shelf, work } from "./sources";

const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const [WIDTH, HEIGHT, COLUMNS] = [600, 900, 6];
const cjk = (language: string) => /^(zh|ja|ko)/.test(language);

const picture = (name: string) => {
  const file = readdirSync(work("art")).find((entry) => entry.replace(/\.[^.]+$/, "") === name);
  if (!file) throw new Error(`No picture art/${name}: run art.ts`);
  return pathToFileURL(work("art", file)).href;
};

/** The cover inside a book of Project Gutenberg's, which the App Store's pictures or these downloaded. */
function edition(number: string, at = "50% 50%"): string {
  const file = [shelf(number), shelf(`g${number}`), work("gutenberg", `g${number}.epub`)].find((path) =>
    existsSync(path),
  );
  if (!file) throw new Error(`No edition ${number}`);
  const inside = unzipSync(readFileSync(file));
  const [cover] = Object.entries(inside).find(([name]) => /(cover|title-page)[^/]*\.(jpe?g|png)$/i.test(name)) ?? [];
  if (!cover) throw new Error(`Edition ${number} has no cover`);
  mkdirSync(work("covers", "editions"), { recursive: true });
  const path = work("covers", "editions", `${number}${extname(cover)}`);
  writeFileSync(path, inside[cover]!);
  return `<img src="${pathToFileURL(path).href}" style="object-position:${at}"/>`;
}

/** A quiet repeated figure behind a title, in the ink's own color. */
function pattern(kind: string | undefined, ink: string): string {
  const svg = (body: string) =>
    `<svg class="pattern" viewBox="0 0 600 900" fill="none" stroke="${ink}" stroke-width="2.5">${body}</svg>`;
  const range = (count: number) => Array.from({ length: count }, (_, index) => index);
  // The same scatter on every run.
  const at = (index: number, salt: number, size: number) => {
    const value = Math.sin(index * 127.1 + salt * 311.7) * 43758.5453;
    return Math.round((value - Math.floor(value)) * size);
  };
  switch (kind) {
    case "rings":
      return svg(
        range(8)
          .map((i) => `<circle cx="236" cy="664" r="${22 + i * 24}"/>`)
          .join(""),
      );
    case "rays":
      return svg(
        `<circle cx="226" cy="680" r="78" fill="${ink}"/>${range(48)
          .map((i) => {
            const angle = (i / 48) * Math.PI * 2;
            const [from, to] = [100, i % 2 ? 160 : 196];
            return `<path d="M${226 + Math.cos(angle) * from} ${680 + Math.sin(angle) * from}L${226 + Math.cos(angle) * to} ${680 + Math.sin(angle) * to}"/>`;
          })
          .join("")}`,
      );
    case "waves":
      return svg(
        range(9)
          .flatMap((row) =>
            range(8).flatMap((column) =>
              [46, 32, 18].map((r) => {
                const [x, y] = [column * 92 - (row % 2 ? 46 : 0), 660 + row * 44];
                return `<path d="M${x - r} ${y}a${r} ${r} 0 0 1 ${r * 2} 0"/>`;
              }),
            ),
          )
          .join(""),
      );
    case "stars":
      return svg(
        `${range(90)
          .map(
            (i) =>
              `<circle cx="${at(i, 1, 600)}" cy="${at(i, 2, 900)}" r="${1 + at(i, 3, 3)}" fill="${ink}" stroke="none"/>`,
          )
          .join("")}<path d="M-20 780C160 700 300 760 620 560"/><path d="M-20 800C160 720 300 780 620 580"/>`,
      );
    case "grid":
      return svg(
        range(12)
          .map((i) => `<path d="M${60 + i * 43.6} 660V840"/>`)
          .join("") + '<path d="M60 660H540M60 840H540"/>',
      );
    case "moon":
      return svg(
        `<circle cx="190" cy="600" r="92" fill="${ink}" stroke="none"/><path d="M0 760C140 690 250 790 380 740S560 720 600 740M0 800C160 740 260 830 400 780S560 770 600 785"/>`,
      );
    case "leaves":
      return svg(
        range(6)
          .map((i) => {
            const [x, y] = [90 + i * 70, 860 - at(i, 5, 60)];
            const top = y - 170 - at(i, 6, 110);
            return `<path d="M${x} 900C${x - 8} ${y - 60} ${x + 14} ${top + 90} ${x + 4} ${top}"/>${range(5)
              .map((leaf) => {
                const ly = top + 10 + leaf * 46;
                const side = leaf % 2 ? 1 : -1;
                return `<path d="M${x + 4} ${ly + 30}q${side * 12} -34 ${side * 44} -38q-${side > 0 ? 6 : -6} 30 ${side * -44} 38z" fill="${ink}"/>`;
              })
              .join("")}`;
          })
          .join(""),
      );
    default:
      return "";
  }
}

function draw(language: string, [title, author, cover]: Shelved): string {
  const letters = Array.from(title).length;
  // Titles in columns stay in one column: the longer, the smaller.
  const column = Math.min(92, Math.floor(560 / (letters * 1.12)));
  const word = Math.max(...title.split(" ").map((part) => part.length));
  const line = Math.min(
    92,
    Math.floor((language === "ru" ? 700 : 780) / word),
    Math.floor(1500 / Math.max(letters, 14)),
  );
  const image = (name: string, at = "50% 50%", zoom = 1) =>
    `<img src="${picture(name)}" style="object-position:${at};transform:scale(${zoom});transform-origin:${at}"/>`;
  const slip = (extra = "") =>
    `<div class="slip" style="font-size:${column}px;${extra}"><b>${title}</b><i>${author}</i></div>`;
  const set = (kind: string, body: string, style = "") => `<div class="cover ${kind}" style="${style}">${body}</div>`;
  if ("real" in cover) return set("real", image(cover.real, cover.at));
  if ("edition" in cover) return set("real", edition(cover.edition, cover.at));
  if ("bound" in cover) {
    const stitches = [90, 330, 570, 810].map((y) => `<path d="M560 ${y}H600"/>`).join("");
    return set(
      "bound",
      `<svg class="pattern" viewBox="0 0 600 900" stroke="#efe8d8" stroke-width="3"><path d="M560 0V900"/>${stitches}</svg>${slip(cover.slip && `background:${cover.slip}`)}`,
      `background-color:${cover.bound}`,
    );
  }
  if ("art" in cover) {
    const { paper = "#f3ecdc", ink = "#211d18" } = cover;
    const body = cjk(language)
      ? slip(`background:${paper};color:${ink};${cover.right ? "left:auto;right:48px" : ""}`)
      : `<div class="band" style="background:${paper};color:${ink}"><b style="font-size:${line}px">${title}</b><i>${author}</i></div>`;
    return set(cjk(language) ? "art" : "art banded", image(cover.art, cover.at, cover.zoom) + body);
  }
  if ("cloth" in cover) {
    const { stamp = "#d9b765" } = cover;
    return set(
      "cloth",
      `<div class="frame"><b style="font-size:${line}px">${title}</b><s></s><i>${author}</i></div>`,
      `background-color:${cover.cloth};color:${stamp}`,
    );
  }
  const { type, ink = "#1f1c18", font } = cover;
  const size = cjk(language) ? Math.min(124, Math.floor(520 / letters)) : line * 1.08;
  return set(
    cjk(language) ? "type columns" : "type",
    `${pattern(cover.pattern, ink)}<div class="words${cover.boxed ? " boxed" : ""}"><b style="font-size:${size}px;${font ? `font-family:'${font}'` : ""}">${title}</b><i>${author}</i></div>`,
    `background:${type};color:${ink}`,
  );
}

const STYLE = `
* { box-sizing: border-box; margin: 0; }
body { width: ${WIDTH * COLUMNS}px; display: flex; flex-wrap: wrap; background: #fff; }
.cover { position: relative; width: ${WIDTH}px; height: ${HEIGHT}px; overflow: hidden; font-family: Baskerville, "Songti SC", serif; }
:lang(zh-Hans) .cover { font-family: "Kaiti SC"; } :lang(zh-Hant) .cover { font-family: "Kaiti TC"; }
:lang(ja) .cover { font-family: "Toppan Bunkyu Midashi Mincho", "Hiragino Mincho ProN"; }
:lang(ko) .cover { font-family: "AppleMyungjo"; } :lang(ru) .cover { font-family: "PT Serif"; }
.cover img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.cover b { font-weight: 600; } .cover i { font-style: normal; } .cover s { display: block; }
.pattern { position: absolute; inset: 0; width: 100%; height: 100%; }
.slip { position: absolute; top: 56px; left: 48px; height: 640px; padding: 34px 20px 28px; writing-mode: vertical-rl; background: #f3ecdc; color: #211d18;
  display: flex; flex-direction: column; justify-content: space-between; align-items: center; text-align: center; line-height: 1.16; outline: 2px solid #211d18; outline-offset: -9px; letter-spacing: .06em; }
.slip i { font-size: 32px; letter-spacing: .12em; }
.bound { background-image: repeating-linear-gradient(90deg, #ffffff0a 0 2px, #0000 2px 5px), repeating-linear-gradient(0deg, #0000000f 0 2px, #0000 2px 5px); }
.columns .words { position: absolute; top: 64px; right: 60px; writing-mode: vertical-rl; display: flex; flex-direction: column; gap: 14px; line-height: 1.12; }
.columns .words i { font-size: 34px; letter-spacing: .14em; align-self: flex-end; }
.columns .boxed { top: 120px; right: auto; left: 210px; background: #161311; padding: 40px 26px; }
.type:not(.columns) .words { position: absolute; inset: 70px 56px; display: flex; flex-direction: column; gap: 26px; line-height: 1.05; }
.type:not(.columns) .words i { font-size: 36px; letter-spacing: .02em; }
.band { position: absolute; inset: auto 0 0 0; padding: 40px 44px 44px; line-height: 1.06; display: flex; flex-direction: column; gap: 16px; }
.banded img { height: 74%; } .band { min-height: 27%; justify-content: center; } .band i { font-size: 33px; }
.cloth { background-image: repeating-linear-gradient(90deg, #ffffff0c 0 2px, #0000 2px 6px), repeating-linear-gradient(0deg, #00000012 0 2px, #0000 2px 6px); }
.frame { position: absolute; inset: 40px; border: 3px solid; outline: 9px solid; outline-offset: -26px; padding: 90px 56px; display: flex; flex-direction: column; justify-content: space-between; align-items: center; text-align: center; line-height: 1.1; }
.frame i { font-size: 36px; } .frame s { width: 120px; height: 3px; background: currentColor; }
`;

/** Draws one language's covers and returns their paths in the shelf's order. */
export async function drawCovers(language: string): Promise<string[]> {
  const books = SHELVES[language];
  if (!books) throw new Error(`No shelf for ${language}`);
  const dir = work("covers", language);
  mkdirSync(dir, { recursive: true });
  const temporary = mkdtempSync(join(tmpdir(), "readaware-covers-"));
  const [page, sheet] = [join(temporary, "sheet.html"), join(temporary, "sheet.png")];
  writeFileSync(
    page,
    `<!doctype html><html lang="${language}"><meta charset="utf-8"><style>${STYLE}</style><body>${books.map((book) => draw(language, book)).join("")}</body></html>`,
  );
  const size = `${WIDTH * COLUMNS},${HEIGHT * Math.ceil(books.length / COLUMNS)}`;
  await $`${CHROME} --headless --disable-gpu --allow-file-access-from-files --hide-scrollbars --user-data-dir=${join(temporary, "profile")} --window-size=${size} --virtual-time-budget=4000 --screenshot=${sheet} ${pathToFileURL(page).href}`.quiet();
  const files = books.map((_, index) => join(dir, `${String(index + 1).padStart(2, "0")}.jpg`));
  await $`magick ${sheet} -crop ${WIDTH}x${HEIGHT} +repage -quality 90 ${join(dir, "%02d.jpg")}`.quiet();
  // ImageMagick counts from 0 and the shelf from 1.
  for (let index = files.length - 1; index >= 0; index--)
    await $`mv ${join(dir, `${String(index).padStart(2, "0")}.jpg`)} ${files[index]}`;
  rmSync(temporary, { recursive: true });
  return files;
}
if (import.meta.main) for (const language of process.argv.slice(2)) await drawCovers(language);
