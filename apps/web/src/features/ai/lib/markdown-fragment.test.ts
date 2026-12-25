import { expect, test } from "bun:test";
import { fragmentTargetId, isFragmentHref } from "./markdown-fragment";

test("recognizes in-reply fragments but not external or empty hrefs", () => {
  expect(isFragmentHref("#user-content-fn-1")).toBe(true);
  expect(isFragmentHref("#")).toBe(false);
  expect(isFragmentHref("https://example.com/#section")).toBe(false);
  expect(isFragmentHref("streamdown:incomplete-link")).toBe(false);
});

test("maps a footnote href to its rendered id without decoding it", () => {
  expect(fragmentTargetId("#user-content-fn-1")).toBe("user-content-fn-1");
  expect(fragmentTargetId("#user-content-fnref-%E6%B3%A81")).toBe("user-content-fnref-%E6%B3%A81");
});

test("maps a model's own anchor to the prefixed id its target is rendered with", () => {
  expect(fragmentTargetId("#summary")).toBe("user-content-summary");
});
