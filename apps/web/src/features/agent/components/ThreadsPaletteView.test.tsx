/** The thread switcher's list: how threads are grouped, dated, searched and walked, and what it says when it has none. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { ThreadSummary } from "@read-aware/core";
import { initI18n } from "@/i18n";
import { installDom, type TestDom } from "@read-aware/ui/testing";
import { ThreadsPaletteView, type ThreadsPaletteViewProps } from "./ThreadsPaletteView";

let dom: TestDom;
beforeEach(async () => {
  dom = installDom();
  await initI18n("en");
});
afterEach(() => dom.cleanup());

const now = new Date(2026, 11, 20, 15, 0).getTime();
const at = (month: number, day: number, hour = 9, minute = 5) =>
  new Date(2026, month - 1, day, hour, minute).toISOString();
const thread = (id: string, title: string, updatedAt: string | undefined, preview = title): ThreadSummary =>
  ({ id, title, preview, updatedAt, messageCount: 2 }) as ThreadSummary;

/** Shows the palette and records what the reader does in it. */
async function show(threads: ThreadSummary[], props: Partial<ThreadsPaletteViewProps> = {}) {
  const did: string[] = [];
  await dom.render(
    <ThreadsPaletteView
      open
      threads={threads}
      isLoading={false}
      loadFailure={null}
      activeThreadId=""
      now={now}
      onClose={() => did.push("close")}
      onRetry={() => did.push("retry")}
      onSelect={(id) => did.push(`open ${id}`)}
      onDelete={(id) => did.push(`delete ${id}`)}
      {...props}
    />,
  );
  return did;
}
const options = () => dom.screen.queryAllByRole("option");
const highlighted = () => options().findIndex((option) => option.getAttribute("aria-selected") === "true");
const search = () => dom.screen.getByRole("combobox", { name: "Search conversations" });
const three = [
  thread("a", "Walden", at(12, 20)),
  thread("b", "Dune", at(12, 19), "What is a sietch?"),
  thread("c", "Emma", at(12, 18)),
];

test("threads stand under when they were last active: a time for today and yesterday, a date before that", async () => {
  await show([
    thread("a", "Walden", at(12, 20)),
    thread("b", "Dune", at(12, 19, 21, 30)),
    thread("c", "Emma", at(12, 15)),
    thread("d", "Middlemarch", at(11, 25)),
    thread("e", "Ulysses", at(3, 4)),
  ]);
  const read = dom.screen
    .getAllByRole("group")
    .map((group) => [
      dom.within(group).getByText(/.+/, { selector: "[role=group] > :first-child" }).textContent,
      dom.within(group).getByRole("option").textContent,
    ]);
  expect(read).toEqual([
    ["Today", "Walden9:05 AM"],
    ["Yesterday", "Dune9:30 PM"],
    ["Previous 7 days", "EmmaDec 15"],
    ["Previous 30 days", "MiddlemarchNov 25"],
    ["March 2026", "UlyssesMar 4"],
  ]);
  expect(dom.screen.getByText("5 results")).toBeDefined();
});

test("a thread whose time cannot be read shows none, and one without a title is a new conversation", async () => {
  await show([thread("a", "Walden", "not a date"), thread("b", "  ", undefined)]);
  expect(dom.screen.getByRole("group", { name: "Older" })).toBeDefined();
  expect(new Set(options().map((option) => option.textContent))).toEqual(new Set(["Walden", "New conversation"]));
});

test("without a pinned clock, a thread just used is today's", async () => {
  await show([thread("a", "Walden", new Date().toISOString())], { now: undefined });
  expect(dom.screen.getByRole("group", { name: "Today" })).toBeDefined();
});

test("the open thread is highlighted and marked; the arrows go round and Enter opens", async () => {
  const did = await show(three, { activeThreadId: "b" });
  expect(options().map((option) => option.getAttribute("aria-current"))).toEqual([null, "true", null]);
  expect(highlighted()).toBe(1);
  await dom.user.click(search());
  await dom.user.keyboard("{ArrowDown}");
  expect(highlighted()).toBe(2);
  await dom.user.keyboard("{ArrowDown}");
  expect(highlighted()).toBe(0);
  await dom.user.keyboard("{ArrowUp}");
  expect(highlighted()).toBe(2);
  await dom.user.keyboard("{Enter}");
  await dom.user.keyboard("{Shift>}{Delete}{/Shift}");
  expect(did).toEqual(["open c", "delete c"]);
});

test("the first thread is highlighted when none of them is open", async () => {
  const did = await show(three, { activeThreadId: "elsewhere" });
  expect(highlighted()).toBe(0);
  await dom.user.click(dom.screen.getByRole("option", { name: /^Emma/ }));
  expect(did).toEqual(["open c"]);
});

test("a search matches a title or the reader's own first words, whatever the case, and highlights the first match", async () => {
  const did = await show(three, { activeThreadId: "c" });
  await dom.user.type(search(), " SIETCH ");
  expect(options().map((option) => option.title)).toEqual(["Dune"]);
  expect(highlighted()).toBe(0);
  expect(dom.screen.getByText("1 result")).toBeDefined();
  await dom.user.clear(search());
  await dom.user.type(search(), "e");
  expect(options().map((option) => option.title)).toEqual(["Walden", "Dune", "Emma"]);
  expect(highlighted()).toBe(0);
  await dom.user.clear(search());
  await dom.user.type(search(), "ulysses ");
  expect(options()).toEqual([]);
  expect(dom.screen.getByText("No conversations match “ulysses”.")).toBeDefined();
  await dom.user.keyboard("{ArrowDown}{Enter}{Shift>}{Delete}{/Shift}");
  expect(did).toEqual([]);
});

test("the highlight stays on a thread when the list gets shorter under it", async () => {
  await show(three);
  await dom.user.click(search());
  await dom.user.keyboard("{ArrowUp}");
  expect(highlighted()).toBe(2);
  await show(three.slice(0, 2));
  expect(highlighted()).toBe(1);
});

test("an empty list, one still loading and one that could not be read each say so", async () => {
  await show([]);
  expect(dom.screen.getByText("No conversations yet.")).toBeDefined();

  await show([], { isLoading: true });
  expect(dom.screen.queryByText("No conversations yet.")).toBeNull();
  expect(dom.screen.getByRole("status")).toBeDefined();
  // Threads already read stay while they are read again.
  await show(three, { isLoading: true });
  expect(options()).toHaveLength(3);

  const did = await show(three, { loadFailure: { body: "The database is busy.", retryable: true } });
  expect(options()).toEqual([]);
  expect(dom.screen.getByText("The database is busy.")).toBeDefined();
  await dom.user.click(dom.screen.getByRole("button", { name: "Try again" }));
  expect(did).toEqual(["retry"]);
  await show([], { loadFailure: { body: "The store is damaged.", retryable: false } });
  expect(dom.screen.queryByRole("button", { name: "Try again" })).toBeNull();
});
