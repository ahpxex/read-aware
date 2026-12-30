import { describe, expect, test } from "bun:test";
import type { PluginInferenceInput } from "@read-aware/plugin-types";
import { sentencesOf } from "../src/sentences";
import { parseTranslation, translatePassage, type Translated } from "../src/translate";
import type { DictionaryContext } from "../src/types";

type Request = PluginInferenceInput & { onText?: (delta: string) => void };
type Reply = string | { text: string; stopReason: string };

/** A model that answers with `reply`, given the numbered sentences of each request. */
function fixture(reply: (sentences: string[], request: Request, turn: number) => Reply) {
  const documents = new Map<string, unknown>();
  const requests: Request[] = [];
  const ctx = {
    locale: "zh-Hans",
    services: {
      storage: {
        get: () => undefined,
        collection: () => ({
          get: async (id: string) => (documents.has(id) ? { data: documents.get(id) } : undefined),
          put: async (id: string, value: unknown) => {
            documents.set(id, value);
          },
        }),
      },
      llm: {
        askDetailed: async (request: Request) => {
          requests.push(request);
          const sentences = request.readingContext!.selection!.split("\n").map((line) => line.replace(/^\[\d+\] /, ""));
          const answer = reply(sentences, request, requests.length);
          const { text, stopReason } = typeof answer === "string" ? { text: answer, stopReason: "stop" } : answer;
          for (let index = 0; index < text.length; index += 3) request.onText?.(text.slice(index, index + 3));
          return { value: text, attempts: [{ stopReason }] };
        },
      },
    },
  } as unknown as DictionaryContext;
  return { ctx, requests, documents };
}
const numbered = (lines: string[]) => lines.map((line, index) => `[${index + 1}] ${line}`).join("\n");
const upper = (sentences: string[]) => numbered(sentences.map((sentence) => sentence.toUpperCase()));
const ignore = () => {};

describe("sentencesOf", () => {
  test("splits a passage, keeping titles and quotes whole", () => {
    expect(sentencesOf("Mr. Darcy bowed. “Will you dance?” she asked. He would not.")).toEqual([
      "Mr. Darcy bowed.",
      "“Will you dance?”",
      "she asked.",
      "He would not.",
    ]);
    expect(sentencesOf("他走了。天黑了！")).toEqual(["他走了。", "天黑了！"]);
  });

  test("a stretch without a letter goes with its neighbour, and nothing is lost of a very long passage", () => {
    expect(sentencesOf("It ended. … And then it began.").join(" ")).toBe("It ended. … And then it began.");
    const long = Array.from({ length: 2500 }, (_, index) => `Number ${index} is here.`).join(" ");
    const sentences = sentencesOf(long);
    expect(sentences.length).toBeLessThanOrEqual(1000);
    expect(sentences.join(" ")).toBe(long);
  });
});

describe("parseTranslation", () => {
  test("reads numbered lines in the shapes models write them, wrapped ones included", () => {
    expect(parseTranslation("```\n[1] 一\n**[2]** 二\n还是二\n3. 三\n```", 3)).toEqual(["一", "二 还是二", "三"]);
  });
  test("a number out of turn belongs to the text", () => {
    expect(parseTranslation("[1] 那是\n1984. 年\n[2] 后来", 2)).toEqual(["那是 1984. 年", "后来"]);
  });
  test("one sentence needs no number, and half a number is not a translation", () => {
    expect(parseTranslation("他走了。", 1)).toEqual(["他走了。"]);
    expect(parseTranslation("[", 1)).toEqual([undefined]);
    expect(parseTranslation("[1", 1)).toEqual([undefined]);
    expect(parseTranslation("no numbers here", 2)).toEqual([undefined, undefined]);
  });
});

describe("translatePassage", () => {
  test("streams sentence by sentence, in the reader's language, and answers from the cache afterwards", async () => {
    const f = fixture(upper);
    const seen: Translated[] = [];
    const input = { sentences: ["one a.", "two b."], context: "around it", bookTitle: "Probe" };
    expect(await translatePassage(f.ctx, input, (next) => seen.push(next))).toEqual(["ONE A.", "TWO B."]);
    expect(seen[0]![1]).toBeUndefined();
    expect(seen[seen.length - 1]).toEqual(["ONE A.", "TWO B."]);
    expect(f.requests).toHaveLength(1);
    expect(f.requests[0]).toMatchObject({ thinking: "off", model: { choice: "lookup" } });
    expect(f.requests[0]!.system).toContain("Simplified Chinese");
    expect(f.requests[0]!.readingContext).toMatchObject({ surrounding: "around it", required: ["selection"] });
    await translatePassage(f.ctx, input, () => expect.unreachable());
    expect(f.requests).toHaveLength(1);
  });

  test("a long passage goes in several requests, each told how the last one ended", async () => {
    const f = fixture(upper);
    const sentences = Array.from({ length: 95 }, (_, index) => `sentence ${index}.`);
    expect(await translatePassage(f.ctx, { sentences }, ignore)).toEqual(sentences.map((text) => text.toUpperCase()));
    expect(f.requests).toHaveLength(3);
    expect(f.requests[1]!.prompt).toContain("SENTENCE 39.");
    expect(f.requests[1]!.readingContext!.surrounding).toBe("sentence 38. sentence 39.");
  });

  test("what a reply left out, or was cut off in, is asked for again", async () => {
    const f = fixture((sentences, _, turn) =>
      turn === 1 ? { text: "[1] A\n[3] half a sent", stopReason: "length" } : upper(sentences),
    );
    expect(await translatePassage(f.ctx, { sentences: ["a", "b", "c"] }, ignore)).toEqual(["A", "B", "C"]);
    expect(f.requests[1]!.readingContext!.selection).toBe("[1] b\n[2] c");
  });

  test("a model that loses the numbers is asked one sentence at a time", async () => {
    const f = fixture((sentences) => sentences.join(" ").toUpperCase());
    expect(await translatePassage(f.ctx, { sentences: ["a.", "b."] }, ignore)).toEqual(["A.", "B."]);
    expect(f.requests).toHaveLength(3);
  });

  test("an empty reply fails and is not cached; a new attempt keeps what there was", async () => {
    const empty = fixture(() => "");
    await expect(translatePassage(empty.ctx, { sentences: ["a.", "b."] }, ignore)).rejects.toMatchObject({
      code: "ai/unknown",
    });
    expect(empty.documents.size).toBe(0);
    const f = fixture(upper);
    expect(await translatePassage(f.ctx, { sentences: ["a.", "b."], translated: ["kept"] }, ignore)).toEqual([
      "kept",
      "B.",
    ]);
  });

  test("a reader who has left stops the requests that would follow", async () => {
    const stop = new AbortController();
    const f = fixture((sentences) => {
      stop.abort();
      return upper(sentences);
    });
    const sentences = Array.from({ length: 60 }, (_, index) => `sentence ${index}.`);
    await expect(translatePassage(f.ctx, { sentences, signal: stop.signal }, ignore)).rejects.toThrow();
    expect(f.requests).toHaveLength(1);
  });
});
