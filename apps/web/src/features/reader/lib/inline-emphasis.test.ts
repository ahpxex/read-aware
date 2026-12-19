import { expect, test } from "bun:test";
import { inlineEmphasisRuns } from "./inline-emphasis";

test("the model's bold and italic markers become emphasis, and no asterisk is left in the text", () => {
  const runs = inlineEmphasisRuns("From **root** *sense*, via _Old French_ forms.");
  expect(runs).toEqual([
    { text: "From " },
    { text: "root", emphasis: "strong" },
    { text: " " },
    { text: "sense", emphasis: "em" },
    { text: ", via " },
    { text: "Old French", emphasis: "em" },
    { text: " forms." },
  ]);
  expect(runs.map((run) => run.text).join("")).not.toMatch(/[*_]/);
});

test("plain text is one run, and a marker without its partner stays as written", () => {
  expect(inlineEmphasisRuns("listless weariness")).toEqual([{ text: "listless weariness" }]);
  expect(inlineEmphasisRuns("5 * 3 = 15")).toEqual([{ text: "5 * 3 = 15" }]);
  expect(inlineEmphasisRuns("")).toEqual([]);
});
