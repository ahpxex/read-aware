import { expect, spyOn, test } from "bun:test";
import type { BookSection } from "@foliate/book.js";
import { BookParseError } from "@foliate/errors.js";
import { loadSection, sectionDocument } from "@foliate/unreadable-section.js";
import { withDom } from "./helpers/foliate-dom.js";

const failing = (error: Error): BookSection => ({
  id: "two.xhtml",
  size: 1,
  load: () => Promise.reject(error),
  createDocument: () => Promise.reject(error),
});

test("a damaged chapter has no text, and a page that says so", () =>
  withDom(async () => {
    const warned = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const section = failing(new BookParseError("damaged"));
      expect(await sectionDocument(section)).toBeNull();
      const { src, release } = await loadSection(section, "Cannot <be> read");
      const page = await (await fetch(src as string)).text();
      expect(page).toContain("Cannot &lt;be&gt; read");
      release();
      expect(warned).toHaveBeenCalledTimes(2);
    } finally {
      warned.mockRestore();
    }
  }));

test("a chapter that could not be reached fails, to be asked for again", async () => {
  const section = failing(new Error("offline"));
  await expect(sectionDocument(section)).rejects.toThrow("offline");
  await expect(loadSection(section, "")).rejects.toThrow("offline");
});
