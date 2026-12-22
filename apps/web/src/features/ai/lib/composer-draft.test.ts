import { expect, test } from "bun:test";
import {
  composerDraftAttachments,
  composerDraftKey,
  composerDraftSends,
  EMPTY_COMPOSER_DRAFT,
  sentComposerDraft,
  withComposerDraft,
  withComposerPassage,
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
    ["global:dune", { text: "Who are the Fremen", images: [], passage: null, passageAsked: false }],
    ["global:walden", { text: "How deep", images: [], passage: null, passageAsked: false }],
  ]);
  expect(withComposerDraft(typed, "global:walden", (draft) => draft)).toBe(typed);
  const sent = withComposerDraft(typed, "global:walden", () => EMPTY_COMPOSER_DRAFT);
  expect([...sent.keys()]).toEqual(["global:dune"]);
});

test("a draft sends its passage first, then its images in the order staged", () => {
  expect(composerDraftAttachments({ text: "Where?", images: [image], passage, passageAsked: false })).toEqual([
    passage,
    image,
  ]);
  expect(composerDraftAttachments(EMPTY_COMPOSER_DRAFT)).toEqual([]);
});

test("a sent draft keeps its passage for follow-ups, which then need words or images of their own", () => {
  const asking = withComposerPassage({ ...EMPTY_COMPOSER_DRAFT, text: "What woods?", images: [image] }, passage);
  expect(composerDraftSends({ ...asking, text: "", images: [] })).toBe(true);

  const sent = sentComposerDraft(asking);
  expect(sent).toEqual({ text: "", images: [], passage, passageAsked: true });
  expect(composerDraftSends(sent)).toBe(false);
  expect(composerDraftSends({ ...sent, text: "  " })).toBe(false);
  expect(composerDraftSends({ ...sent, text: "And why?" })).toBe(true);
  expect(composerDraftSends({ ...sent, images: [image] })).toBe(true);
  expect(composerDraftAttachments({ ...sent, text: "And why?" })).toEqual([passage]);

  // Another passage is a new question, askable on its own again; removing
  // the passage, or sending a draft without one, leaves nothing behind.
  const other = { ...passage, text: "I wished to live deliberately" };
  expect(composerDraftSends(withComposerPassage(sent, other))).toBe(true);
  expect(withComposerPassage(sent, null)).toEqual({ ...EMPTY_COMPOSER_DRAFT, passageAsked: false });
  expect(sentComposerDraft({ ...EMPTY_COMPOSER_DRAFT, text: "Hello" })).toBe(EMPTY_COMPOSER_DRAFT);
});
