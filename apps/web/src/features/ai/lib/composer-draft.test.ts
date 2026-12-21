import { expect, test } from "bun:test";
import {
  composerDraftAttachments,
  composerDraftKey,
  EMPTY_COMPOSER_DRAFT,
  withComposerDraft,
  type ComposerDraft,
} from "./composer-draft";

const passage = { kind: "selection", text: "I went to the woods", cfiRange: null, chapterHref: null } as const;
const image = { kind: "image", cacheKey: "a".repeat(64), name: "Map of the pond" } as const;

test("a book's conversation and a global thread with the same id keep separate drafts", () => {
  expect(composerDraftKey({ kind: "book", id: "walden" })).not.toBe(composerDraftKey({ kind: "global", id: "walden" }));
});

test("changing one draft leaves the others; a draft emptied is dropped; no change keeps the same map", () => {
  const drafts = new Map<string, ComposerDraft>([
    ["global:dune", { ...EMPTY_COMPOSER_DRAFT, text: "Who are the Fremen" }],
  ]);
  const typed = withComposerDraft(drafts, "global:walden", (draft) => ({ ...draft, text: "How deep" }));
  expect([...typed.entries()]).toEqual([
    ["global:dune", { text: "Who are the Fremen", images: [], passage: null }],
    ["global:walden", { text: "How deep", images: [], passage: null }],
  ]);
  expect(withComposerDraft(typed, "global:walden", (draft) => draft)).toBe(typed);
  const sent = withComposerDraft(typed, "global:walden", () => EMPTY_COMPOSER_DRAFT);
  expect([...sent.keys()]).toEqual(["global:dune"]);
});

test("a draft sends its passage first, then its images in the order staged", () => {
  expect(composerDraftAttachments({ text: "Where?", images: [image], passage })).toEqual([passage, image]);
  expect(composerDraftAttachments(EMPTY_COMPOSER_DRAFT)).toEqual([]);
});
