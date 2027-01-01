/** Replies and notes are set for the interface's language, from the moment it changes. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installDom, type TestDom } from "@read-aware/ui/testing";
import { act } from "react";
import { eventually } from "@tests/helpers/eventually";
import { i18n, initI18n } from "@/i18n";
import { useContentTypography } from "./useContentTypography";

let dom: TestDom;
beforeEach(async () => {
  dom = installDom();
  await initI18n("en");
  await i18n.changeLanguage("en");
});
afterEach(async () => {
  await dom.cleanup();
  await i18n.changeLanguage("en");
});

function Root() {
  useContentTypography();
  return null;
}

test("a new interface language sets replies in its own line height at once", async () => {
  await dom.render(<Root />);
  const lineHeight = () => document.documentElement.style.getPropertyValue("--ra-content-line-height");
  expect(lineHeight()).toBe("1.65");
  await act(() => i18n.changeLanguage("zh-Hans"));
  await eventually(() => expect(lineHeight()).toBe("1.75"));
});
