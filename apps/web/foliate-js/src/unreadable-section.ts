// READAWARE: a chapter whose file is missing or damaged must not end the book.
//
// Asking for it again brings the same answer, so a turn that fails on it would
// leave the reader in front of it for good. A page that says so stands in its
// place, and the book goes on. What may work the next time (a file that could
// not be reached) still fails.

import type { BookSection, PageSource } from "./book.js";
import { isParseFailure } from "./errors.js";

/** The document whose text `section` is, or null for a file that cannot be read: it has no words to find, and the other chapters' are still there. */
export async function sectionDocument(section: BookSection): Promise<Document | null> {
  try {
    return (await section.createDocument?.()) ?? null;
  } catch (error) {
    if (!isParseFailure(error)) throw error;
    console.warn(`Section ${String(section.id)} cannot be read; it has no text`, error);
    return null;
  }
}

/** What `section` shows, held until `release`. `text` is what to say when it cannot be read, in the reader's language. */
export async function loadSection(
  section: BookSection,
  text: string,
): Promise<{ src: string | PageSource; release: () => void }> {
  try {
    const src = await section.load();
    return { src, release: () => section.unload?.() };
  } catch (error) {
    if (!isParseFailure(error)) throw error;
    console.warn(`Section ${String(section.id)} cannot be read; a page says so in its place`, error);
    const page = document.implementation.createHTMLDocument("");
    const words = page.createElement("p");
    words.textContent = text;
    // Nothing of the book: not to be marked, and not in anyone's way.
    words.style.cssText = "margin: 30vh 1em 0; text-align: center; user-select: none; -webkit-user-select: none";
    page.body.append(words);
    const src = URL.createObjectURL(
      new Blob([`<!doctype html>${page.documentElement.outerHTML}`], { type: "text/html; charset=utf-8" }),
    );
    return { src, release: () => URL.revokeObjectURL(src) };
  }
}
