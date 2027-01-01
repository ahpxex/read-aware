/** The question about leaving the app for a link outlives the reply's rendering: a reply that settles mounts anew. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { ToastProvider } from "@read-aware/ui";
import { installDom, type TestDom } from "@read-aware/ui/testing";
import { eventually } from "@tests/helpers/eventually";
import { initI18n } from "@/i18n";
import { Markdown } from "./Markdown";
import { MarkdownLinkDialog } from "./MarkdownLinkDialog";

let dom: TestDom;
beforeEach(async () => {
  dom = installDom();
  await initI18n("en");
});
afterEach(() => dom.cleanup());

test("a line in bold titles its part, also where the text goes on right after it", async () => {
  await dom.render(<Markdown settled>{"**Before it**\nThe chapter opens.\n\n**First** things first."}</Markdown>);
  expect(dom.screen.getAllByRole("heading").map((heading) => heading.textContent)).toEqual(["Before it"]);
  expect(dom.screen.getByText("The chapter opens.").tagName).toBe("P");
});

const show = (key: string, settled: boolean, text: string) =>
  dom.render(
    <ToastProvider>
      <Markdown key={key} settled={settled}>
        {text}
      </Markdown>
      <MarkdownLinkDialog />
    </ToastProvider>,
  );

test("a link clicked while the reply is written is still asked about once the reply is done", async () => {
  const text = "See [the catalog](https://example.com/refactoring)";
  await show("streaming", false, text);
  await dom.user.click(dom.screen.getByRole("link", { name: "the catalog" }));
  await show("saved", true, `${text}, and more.`);
  const dialog = dom.screen.getByRole("dialog", { name: "Open external link?" });
  expect(dialog.textContent).toContain("https://example.com/refactoring");

  await dom.user.click(dom.screen.getByRole("button", { name: "Close" }));
  await eventually(() => expect(dom.screen.queryByRole("dialog")).toBeNull());
});
