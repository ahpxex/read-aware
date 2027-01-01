import { expect, test } from "bun:test";
import { replyMarkdown } from "./reply-markdown";

test("a line in bold is the heading it stands for", () => {
  expect(replyMarkdown("**目标与难题**\n\n正文")).toBe("#### 目标与难题\n\n正文");
  expect(replyMarkdown("正文\n\n**Where it leads**:  \n\n- one")).toBe("正文\n\n#### Where it leads:\n\n- one");
});

test("a heading is kept apart from the text or the list in the next line", () => {
  expect(replyMarkdown("**它前面在讲什么**\nMotivation 先说了")).toBe("#### 它前面在讲什么\nMotivation 先说了");
  expect(replyMarkdown("**位置**\n- 第一")).toBe("#### 位置\n- 第一");
});

test("words in bold that open, close or stand in a paragraph stay as they are", () => {
  for (const text of [
    "**先分类**（第 20 段）：在信仰之上\n\n正文",
    "**A** and **B**\n\nmore",
    "正文的第一行\n**中间一行**\n再一行",
    "- **它依赖前提**\n- 第二",
    "> **引文**\n\n正文",
  ])
    expect(replyMarkdown(text)).toBe(text);
});

test("as a reply is written, a line becomes a heading only once it has ended", () => {
  for (const text of ["**先", "**先分类**", "**先分类**（第"]) expect(replyMarkdown(text)).toBe(text);
  expect(replyMarkdown("**先分类**\n")).toBe("#### 先分类\n");
  expect(replyMarkdown("正文\n\n**所以凶手是他。**")).toBe("正文\n\n**所以凶手是他。**");
});

test("the space after a full-width mark is dropped, other spaces are not", () => {
  expect(replyMarkdown("- **它依赖前提。** 这套推演")).toBe("- **它依赖前提。**这套推演");
  expect(replyMarkdown("**甲。** 乙 **丙：** “丁”")).toBe("**甲。**乙 **丙：**“丁”");
  for (const text of ["**It depends.** This one", "**前提** 这套", "**前提。** Test"])
    expect(replyMarkdown(text)).toBe(text);
});

test("code is left alone", () => {
  const code = "```md\n**title**\n\n**甲。** 乙\n```\n";
  expect(replyMarkdown(code)).toBe(code);
  expect(replyMarkdown(`${code}\n**后面**\n\n正文`)).toBe(`${code}\n#### 后面\n\n正文`);
});
