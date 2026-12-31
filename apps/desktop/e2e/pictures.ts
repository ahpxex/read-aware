/**
 * A picture of every screen, for `bun run shots` (scripts/shots.ts): the page
 * walks call `picture` where they look at a screen, and it does nothing in
 * every other run.
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { App } from "@ahpx/understudy";
import { type Language, LANGUAGES } from "./languages";

/** The directory a run keeps its pictures in. */
export const SHOTS_ENV = "READAWARE_SHOTS_DIR";
/** The looks to go through, instead of a walk's own: `en-light,zh-Hans-dark`. */
export const LOOKS_ENV = "READAWARE_SHOTS_LOOKS";
/** What the pictures of a directory are of: a line of JSON each (`Picture`). */
export const PICTURES_FILE = "pictures.jsonl";

export type Theme = "light" | "dark";
/** How the app looks during a walk. */
export interface Look {
  language: Language;
  theme: Theme;
}

export interface Picture {
  device: string;
  look: string;
  screen: string;
  /** Inside the directory. */
  file: string;
  /** Where the dialog in front is, if one is open. */
  front?: Box;
}

/** A part of a picture, in shares of its width and height. */
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export const lookName = ({ language, theme }: Look): string => `${language}-${theme}`;

export function parseLooks(names: string): Look[] {
  return names.split(",").map((name) => {
    const [, language, theme] = /^(.+?)(?:-(light|dark))?$/.exec(name.trim()) ?? [];
    if (!language || !(language in LANGUAGES)) {
      throw new Error(`No look "${name}": name one of ${Object.keys(LANGUAGES).join(", ")}, with -dark for dark`);
    }
    return { language: language as Language, theme: (theme ?? "light") as Theme };
  });
}

/** The looks this run asks for, or `own`. */
export function looksOr(own: readonly Look[]): readonly Look[] {
  const asked = process.env[LOOKS_ENV];
  return asked ? parseLooks(asked) : own;
}

const slug = (text: string) =>
  text
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();

/** Runs in the page: takes out what differs from run to run, and between two pictures of the same screen. */
function steady(): void {
  // A caret blinks, a spinner turns, and the tip of the button pressed last comes and goes.
  if (!document.getElementById("steady")) {
    const style = document.createElement("style");
    style.id = "steady";
    style.textContent = `
      * { caret-color: transparent !important }
      [role=status] { animation: none !important }
      [role=tooltip] { visibility: hidden !important }`;
    document.head.append(style);
  }
  // Settings name the directory the app keeps its data in, which is a new one in every run.
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const text = texts.currentNode as Text;
    if (text.data.includes("understudy-")) text.data = text.data.replace(/understudy-\w+/g, "understudy-000000");
  }
}

/** Runs in the page: where the dialog in front is; nowhere while a notice lies beside it, which belongs to what is seen. */
function dialogInFront(): Box | undefined {
  const notices = [...document.querySelectorAll("[role=status], [role=alert]")];
  if (
    notices.some((notice) => notice.checkVisibility() && getComputedStyle(notice.parentElement!).position === "fixed")
  )
    return undefined;
  const top = [...document.querySelectorAll("[role=dialog]")].filter((dialog) => dialog.checkVisibility()).at(-1);
  if (!top) return undefined;
  const { left, top: above, width, height } = top.getBoundingClientRect();
  return { left: left / innerWidth, top: above / innerHeight, width: width / innerWidth, height: height / innerHeight };
}

/** Keeps a picture of the screen as it stands, in a run that asks for them. */
export async function picture(app: App, device: string, look: Look, screen: string): Promise<void> {
  const dir = process.env[SHOTS_ENV];
  if (!dir) return;
  await app.evaluate(steady);
  const front = (await app.evaluate(dialogInFront)) ?? undefined;
  const taken: Picture = {
    device,
    look: lookName(look),
    screen,
    file: join(slug(device), lookName(look), `${slug(screen)}.png`),
    front,
  };
  mkdirSync(join(dir, slug(device), lookName(look)), { recursive: true });
  await app.screenshot({ path: join(dir, taken.file) });
  appendFileSync(join(dir, PICTURES_FILE), `${JSON.stringify(taken)}\n`);
}
