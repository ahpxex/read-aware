/**
 * The walk of `book-walk.ts` for a page that has a book open already: the e2e
 * tests bundle this file and run it in the app, whose reader is then the one
 * that is walked. It leaves `walkOpenBook` on the window, which begins at the
 * book's first page wherever it was open.
 */
import type { View } from "@foliate/view";
import { walkBook } from "./book-walk";
import type { WalkOptions } from "./walking";

Object.assign(window, {
  walkOpenBook: async (options: WalkOptions) => {
    const view = document.querySelector<View>("foliate-view");
    if (!view) throw new Error("No book is open");
    await view.goTo(view.book?.sections.findIndex((section) => section.linear !== "no") ?? 0);
    return walkBook(view, options);
  },
});
