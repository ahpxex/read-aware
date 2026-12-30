/**
 * A page that tells someone what changed: `bun run shots --notes changes.json`.
 * It shows only the screens the notes name, before and after, with what is said
 * about them, in one file that can be sent as it is. The notes:
 *
 *   {
 *     "title": "…", "about": "…",
 *     "look": "zh-Hans-light",             the first one there is, unless said
 *     "sections": [{
 *       "title": "…",
 *       "asked": "…",                      what somebody had asked for, in their words
 *       "notes": ["…"],
 *       "screens": ["Settings, AI (1)", { "before": "an old name", "after": "a new name" }]
 *     }]
 *   }
 *
 * A screen has the name its walk gives it, and `target/shots/index.html` shows them all.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Box, Picture } from "../e2e/pictures";
import { readPng } from "../e2e/images";
import { picturesOf } from "./shots-report";

type Screen = string | { before?: string; after?: string };

export interface Notes {
  title: string;
  about?: string;
  look?: string;
  sections: { title: string; asked?: string; notes?: string[]; screens: Screen[] }[];
}

export function readNotes(file: string): Notes {
  const notes = JSON.parse(readFileSync(file, "utf8")) as Partial<Notes>;
  if (!notes.title || !Array.isArray(notes.sections)) throw new Error(`${file} needs a title and sections`);
  for (const section of notes.sections)
    if (!section.title || !Array.isArray(section.screens))
      throw new Error(`A section of ${file} needs a title and screens`);
  return notes as Notes;
}

const WHOLE: Box = { left: 0, top: 0, width: 1, height: 1 };

/** The part of two pictures to show: around the dialogs in front, if both have one, so that they are large enough to read. */
export function partToShow(pictures: readonly Pick<Picture, "front">[]): Box {
  const fronts = pictures.map(({ front }) => front);
  if (fronts.length === 0 || !fronts.every((front) => front !== undefined)) return WHOLE;
  const left = Math.max(0, Math.min(...fronts.map((front) => front.left)));
  const top = Math.max(0, Math.min(...fronts.map((front) => front.top)));
  const right = Math.min(1, Math.max(...fronts.map((front) => front.left + front.width)));
  const bottom = Math.min(1, Math.max(...fronts.map((front) => front.top + front.height)));
  return { left, top, width: right - left, height: bottom - top };
}

/** The pictures a page of notes shows, by section. */
export function notedPictures(notes: Notes, beforeDir: string, afterDir: string) {
  const [before, after] = [beforeDir, afterDir].map((dir) => [...picturesOf(dir).values()]) as [Picture[], Picture[]];
  const key = ({ device, look }: Picture) => `${device} ${look}`;
  const both = after.find(
    (picture) => (!notes.look || picture.look === notes.look) && before.some((one) => key(one) === key(picture)),
  );
  if (!both)
    throw new Error(
      `The two versions have no pictures of the same device ${notes.look ? `in ${notes.look}` : "and look"}`,
    );
  const find = (pictures: Picture[], screen: string | undefined) =>
    pictures.find((picture) => key(picture) === key(both) && picture.screen === screen);
  return notes.sections.map(({ screens, ...section }) => ({
    ...section,
    pairs: screens.map((screen) => {
      const names = typeof screen === "string" ? { before: screen, after: screen } : screen;
      const pair = { before: find(before, names.before), after: find(after, names.after) };
      if (
        typeof screen === "string"
          ? !pair.before && !pair.after
          : (["before", "after"] as const).some((side) => names[side] && !pair[side])
      ) {
        const known = [
          ...new Set(
            [...before, ...after].filter((picture) => key(picture) === key(both)).map((picture) => picture.screen),
          ),
        ];
        throw new Error(`No picture of ${JSON.stringify(screen)} in ${key(both)}. There are: ${known.join("; ")}`);
      }
      return pair;
    }),
  }));
}

const escaped = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const percent = (share: number) => `${(share * 100).toFixed(3)}%`;

/** Writes the page, with its pictures inside it. */
export async function writeNotes(file: string, notes: Notes, beforeDir: string, afterDir: string): Promise<void> {
  const figure = (dir: string, picture: Picture, part: Box, said: string, title: string) => {
    const bytes = readFileSync(join(dir, picture.file));
    const { width, height } = readPng(bytes);
    const frame = `aspect-ratio: ${Math.round(part.width * width)} / ${Math.round(part.height * height)}`;
    const place = `width: ${percent(1 / part.width)}; left: ${percent(-part.left / part.width)}; top: ${percent(-part.top / part.height)}`;
    return `<figure><figcaption>${said}</figcaption><button type="button" class="shot" style="${frame}" aria-label="放大：${escaped(title)}，${said}"><img style="${place}" alt="${escaped(title)}，${said}" src="data:image/png;base64,${bytes.toString("base64")}"></button></figure>`;
  };
  const sections = notedPictures(notes, beforeDir, afterDir).map(({ title, asked, notes: said = [], pairs }) => {
    const shown = pairs.map(({ before, after }) => {
      const part = partToShow([before, after].filter((picture) => picture !== undefined));
      const figures = [
        before && figure(beforeDir, before, part, "之前", title),
        after && figure(afterDir, after, part, "现在", title),
      ];
      return `<div class="pair">${figures.filter(Boolean).join("")}</div>`;
    });
    return `<section>
<h2>${escaped(title)}</h2>
${asked ? `<blockquote>${escaped(asked)}</blockquote>` : ""}
${said.length > 0 ? `<ul>${said.map((note) => `<li>${escaped(note)}</li>`).join("")}</ul>` : ""}
${shown.join("\n")}
</section>`;
  });
  const template = await Bun.file(join(import.meta.dir, "shots-notes.html")).text();
  const filled: Record<string, string> = {
    title: escaped(notes.title),
    about: notes.about ? `<p>${escaped(notes.about)}</p>` : "",
    sections: sections.join("\n"),
  };
  writeFileSync(
    file,
    template.replace(/<!-- (title|about|sections) -->/g, (_, name: string) => filled[name] ?? ""),
  );
}
