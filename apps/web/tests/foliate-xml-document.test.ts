import { expect, test } from "bun:test";
import { orderTags, parseXML } from "@foliate/xml-document.js";
import { withDom } from "./helpers/foliate-dom.js";

const PARAGRAPHS = { elements: new Set(["p"]), before: new Set(["p", "section"]) };
const read = (text: string) => new XMLSerializer().serializeToString(parseXML(text, "test", PARAGRAPHS));

test("tags are put in order where XML refuses them", () =>
  withDom(async () => {
    expect(read("<a><p>one<p>two</a>")).toBe("<a><p>one</p><p>two</p></a>");
    expect(read("<a><p><b><i>x</b></i> y</p></a>")).toBe("<a><p><b><i>x</i></b> y</p></a>");
    expect(read("<a><p>cut <b>sho")).toBe("<a><p>cut <b>sho</b></p></a>");
    expect(read("<a>1</a><b>after</b>")).toBe("<a>1<b>after</b></a>");
    expect(read("junk <a><p>1 < 2 & 3</p></z></a>")).toBe("<a><p>1 &lt; 2 &amp; 3</p></a>");
    expect(read('<a><p k="1" k="2" m=3>x</a>')).toBe('<a><p k="1" m="3">x</p></a>');
    expect(() => parseXML("no markup", "test")).toThrow("test");
  }));

test("no document makes the reading of its tags slow", () => {
  const many = 50_000;
  const hostile = [
    `<a>${"<b>x".repeat(many)}${"</c>".repeat(many)}</a>`,
    `<a>${"<p>".repeat(many)}</a></a>`,
    `<a></${"n".repeat(many * 4)}`,
    `<a><${"n".repeat(many * 4)}`,
    `<a><p ${"n".repeat(many * 4)}></a>`,
    `<a>${Array.from({ length: many }, (_, at) => `<n${at}:b>`).join("")}</a>`,
    `<a>${'<b "'.repeat(many)}</a>`,
  ];
  for (const text of hostile) {
    const started = performance.now();
    orderTags(text, PARAGRAPHS);
    expect(performance.now() - started).toBeLessThan(2000);
  }
  // What lies too deep keeps its words.
  expect(orderTags(`${"<b>".repeat(2000)}deep${"</b>".repeat(2000)}`).replace(/<[^>]*>/g, "")).toBe("deep");
});
