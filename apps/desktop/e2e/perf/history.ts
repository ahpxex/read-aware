/** Years of reading, as changes to commit: thousands of marks and a session for most days. */
import type { DomainDraft } from "../seams";
import { seededRandom } from "../fault-proxy";

const DAY_MS = 86_400_000;
const WORDS =
  "every reader marks the lines that seem to have been written for them alone and returns to few of them".split(" ");
const COLORS = ["yellow", "green", "blue", "pink"];

/** `count` marks spread over `books`, every fourth with a note. */
export function marks(books: readonly string[], count: number, seed = 1): DomainDraft[] {
  const random = seededRandom(seed);
  const sentence = (words: number) =>
    Array.from({ length: words }, () => WORDS[Math.floor(random() * WORDS.length)]).join(" ");
  return Array.from({ length: count }, (_, index) => {
    const bookId = books[index % books.length];
    const createdAt = new Date(Date.now() - (count - index) * 3_600_000).toISOString();
    return index % 4 === 3
      ? {
          type: "note.created",
          payload: {
            noteId: crypto.randomUUID(),
            bookId,
            quotedText: sentence(18),
            body: `Note ${index}. ${sentence(24)}`,
            createdAt,
          },
        }
      : {
          type: "highlight.created",
          payload: {
            highlightId: crypto.randomUUID(),
            bookId,
            text: `Passage ${index}. ${sentence(30)}`,
            color: COLORS[index % COLORS.length],
            createdAt,
          },
        };
  });
}

/** Reading on each of the last `days` days, `perDay` books a day. */
export function sessions(books: readonly string[], days: number, perDay = 3, seed = 2): DomainDraft[] {
  const random = seededRandom(seed);
  const drafts: DomainDraft[] = [];
  for (let back = days; back > 0; back--) {
    for (let nth = 0; nth < perDay; nth++) {
      const start = new Date(Date.now() - back * DAY_MS);
      start.setHours(8 + nth * 4, 0, 0, 0);
      const ms = 300_000 + Math.floor(random() * 2_700_000);
      const pad = (value: number) => String(value).padStart(2, "0");
      drafts.push({
        type: "book.sessionRecorded",
        payload: {
          bookId: books[Math.floor(random() * books.length)],
          ms,
          startedAt: start.getTime(),
          endedAt: start.getTime() + ms,
          localDay: `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`,
          localHour: start.getHours(),
        },
      });
    }
  }
  return drafts;
}
