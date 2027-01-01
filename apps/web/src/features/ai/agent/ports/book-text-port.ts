import { resourceModelImage } from "@/services/model-image";
import type { DomainActor } from "@/platform/domain-actor";
/** Agent-specific chapter hrefs and spoiler bounds over shared library reads. */
import { type BookTextPort, type ChapterRef } from "@read-aware/agent";
import { getDigestContentVersion } from "@/domain/book-digest";
import { awaitBookText, getDigestChapterSource } from "@/features/library/lib/book-text-store";
import {
  chapterHrefsThrough,
  createLibraryDomain,
  getTextChapters,
  locateExtractedText,
  readTextChapter,
  searchShelfBooks,
} from "@/domain/library";
import { openBookImageResource } from "@/domain/library-book-images";
import { agentResources } from "@/services/resources";

export function createBookTextPort(origin: DomainActor = "agent"): BookTextPort {
  const library = createLibraryDomain(origin).queries.books;
  return {
    prepare: (bookId, { waitMs, signal }) => awaitBookText(String(bookId), waitMs, signal, origin),
    getSourceVersion: (id, signal) => getDigestContentVersion(id, signal, true),
    getDigestChapter: (id, index, version, signal) => getDigestChapterSource(id, index, version, signal, origin),
    getNavigationToc: library.getNavigationToc,
    listNavigationTargets: library.listNavigationTargets,
    listImages: async ({ throughChapterIndex, ...input }, signal) => {
      const hrefs = await chapterHrefsThrough(input.bookId, throughChapterIndex, origin);
      return library.listImages(input, signal, hrefs);
    },
    readImageInput: async (ownerKey, { throughChapterIndex, ...input }, signal) => {
      const hrefs = await chapterHrefsThrough(input.image.bookId, throughChapterIndex, origin);
      const owner = agentResources(ownerKey, ownerKey.startsWith("book:") ? ownerKey.slice(5) : undefined);
      const result = await openBookImageResource(owner, input, signal, hrefs);
      if (result.status !== "ready") return result;
      try {
        return {
          status: "ready",
          image: result.image,
          input: await resourceModelImage(owner, result.resource.id, signal),
        };
      } finally {
        await owner.release(result.resource.id);
      }
    },
    listReferences: async ({ throughChapterIndex, ...input }, signal) => {
      const hrefs = await chapterHrefsThrough(input.bookId, throughChapterIndex, origin);
      return library.listReferences(input, signal, hrefs);
    },
    readReference: async ({ throughChapterIndex, ...input }, signal) => {
      const hrefs = await chapterHrefsThrough(input.reference.bookId, throughChapterIndex, origin);
      return library.readReference(input, signal, hrefs);
    },
    readRange: async ({ throughChapterIndex, ...input }, signal) => {
      const hrefs = await chapterHrefsThrough(input.range.bookId, throughChapterIndex, origin);
      return library.readRange(input, signal, hrefs);
    },
    searchLocations: async ({ throughChapterIndex, ...input }, signal) => {
      const hrefs = await chapterHrefsThrough(input.bookId, throughChapterIndex, origin);
      return library.searchLocations(input, signal, hrefs);
    },
    getToc: async (bookId) =>
      (await getTextChapters(String(bookId), origin)).map<ChapterRef>((chapter) => ({
        index: chapter.index,
        title: chapter.title,
        chars: chapter.chars,
        hrefs: chapter.hrefs,
        blocks: chapter.blocks,
        unit: chapter.unit,
      })),
    getChapterText: async (bookId, chapterIndex) =>
      (await readTextChapter(String(bookId), chapterIndex, { text: true, layout: false }, origin))?.text,
    getChapterLayout: async (bookId, chapterIndex) =>
      (await readTextChapter(String(bookId), chapterIndex, { text: false, layout: true }, origin))?.layout,
    locate: (bookId, target, signal) => locateExtractedText(String(bookId), target, signal, origin),
    searchText: library.searchText,
    searchShelf: searchShelfBooks,
  };
}
