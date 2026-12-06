import { expect, test } from "bun:test";
import { misplacedPunctuation } from "./check-chinese-punctuation";

const flagged = (text: string) => misplacedPunctuation(text).length;

test("half-width marks beside Chinese are reported", () => {
  expect(flagged("打不开支付页面,请重试。")).toBe(1);
  expect(flagged("最多钉选 {{count}} 个,请先取下一个。")).toBe(1);
  expect(flagged("方案:{{tier}}")).toBe(1);
  expect(flagged("对账单有疑问?")).toBe(1);
  expect(flagged("稳定版只接收正式发布;测试版还会接收预发布版本")).toBe(1);
  expect(flagged("内置 AI,无需配置 key")).toBe(1);
  // A pair around Chinese counts once, whatever sits beside it.
  expect(flagged("本月已用 {{used}} credits(不限量)")).toBe(1);
  expect(flagged("模型服务商(TLS 加密)。")).toBe(1);
});

test("the fix is shown in context", () => {
  expect(misplacedPunctuation("已发送,谢谢")).toEqual(["已发送[, → ，]谢谢"]);
  expect(misplacedPunctuation("用量(按牌价)。")).toEqual(["用量[(按牌价) → （按牌价）]。"]);
});

test("correct Chinese and the half-width marks it keeps pass", () => {
  expect(flagged("打不开支付页面，请重试。")).toBe(0);
  expect(flagged("每月 5,000 AI credits——约一千次对话")).toBe(0);
  expect(flagged("先看[定价方案](/pricing)。一般本地阅读不需要账号。")).toBe(0);
  expect(flagged("必须是 Sandbox 允许的 HTTP(S) 来源。")).toBe(0);
  expect(flagged("输入有效的 http(s) 订阅地址")).toBe(0);
});

test("other languages keep their own conventions", () => {
  // Japanese: kana mark the string as not Chinese.
  expect(flagged("プラン: {{tier}}")).toBe(0);
  expect(flagged("不明な権限: {{value}}")).toBe(0);
  // An English sentence naming a Chinese service keeps its commas.
  expect(
    flagged("The new WebDAV Sync plugin turns any WebDAV host — Nextcloud, 坚果云, and friends — into a sync backend."),
  ).toBe(0);
  expect(flagged("Many providers require an app-specific password (Nextcloud app password, 坚果云应用密码).")).toBe(0);
});

test("placeholders and markup do not make a short Chinese string look English", () => {
  expect(flagged("书:{{title}}")).toBe(1);
  expect(flagged("{{count}} 本书,共 {{duration}}")).toBe(1);
  expect(flagged("由 <author>AHpx</author> 打造,谢谢")).toBe(1);
});

test("a string from a Chinese resource is checked whatever its script mix", () => {
  const mostlyLatin = "service:network 需要明确的 networkAccess.origins 授权,否则拒绝。";
  expect(misplacedPunctuation(mostlyLatin)).toEqual([]);
  expect(misplacedPunctuation(mostlyLatin, true)).toHaveLength(1);
});
