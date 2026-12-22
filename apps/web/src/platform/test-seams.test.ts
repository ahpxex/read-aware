import { expect, test } from "bun:test";
import { commitDomainEvents } from "./domain-events";
import { localKV } from "./local-store";
import { publishTestSeams, type TestSeams } from "./test-seams";

test("the tests' way in is the app's own seams, not copies of them", () => {
  const page = globalThis as { __readawareTestSeams?: TestSeams };
  expect(page.__readawareTestSeams).toBeUndefined();
  try {
    publishTestSeams();
    expect(page.__readawareTestSeams?.commitDomainEvents).toBe(commitDomainEvents);
    expect(page.__readawareTestSeams?.localKV).toBe(localKV);
  } finally {
    delete page.__readawareTestSeams;
  }
});
