/**
 * What the assistant asks the reader in the chat: a form, a question or a
 * permission. What the reader fills in is what is sent, once; a form with a
 * mistake says which field and why and is not sent; a settled answer stays
 * readable in the transcript.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { InteractionFormField } from "@read-aware/core";
import { initI18n } from "@/i18n";
import { installDom, type TestDom } from "@read-aware/ui/testing";
import type { ChatInteractionAnswer, ChatInteractionPart, ChatInteractionRequest } from "../lib/chat-types";
import { ChatInteractionPrompt } from "./ChatInteractionPrompt";

let dom: TestDom;
beforeEach(async () => {
  dom = installDom();
  await initI18n("en");
});
afterEach(() => dom.cleanup());

const base = { id: "ask-1", threadKey: "global:test" };
const pending = (request: ChatInteractionRequest): ChatInteractionPart => ({
  type: "interaction",
  id: request.id,
  state: "pending",
  request,
});
const form = (fields: InteractionFormField[]) => pending({ ...base, kind: "form", title: "Reading plan", fields });

/** Shows the prompt and returns the answers it sends; `taken` is what the turn says to each. */
async function show(part: ChatInteractionPart, taken = true) {
  const answers: Array<{ id: string; answer: ChatInteractionAnswer }> = [];
  await dom.render(
    <ChatInteractionPrompt
      part={part}
      onRespond={(id, answer) => {
        answers.push({ id, answer });
        return taken;
      }}
    />,
  );
  return answers;
}
const button = (name: string) => dom.screen.getByRole<HTMLButtonElement>("button", { name });
const plan: InteractionFormField[] = [
  { id: "goal", kind: "text", label: "Goal", required: true },
  { id: "minutes", kind: "number", label: "Minutes a day", min: 5, max: 60 },
];

test("a form with mistakes names each one beside its field and is not sent", async () => {
  const answers = await show(form(plan));
  await dom.user.type(dom.screen.getByRole("spinbutton", { name: "Minutes a day" }), "61");
  await dom.user.click(button("Continue"));

  expect(answers).toEqual([]);
  const goal = dom.screen.getByRole("textbox", { name: "Goal", description: "Complete this field." });
  expect(goal.getAttribute("aria-invalid")).toBe("true");
  const minutes = dom.screen.getByRole("spinbutton", { name: "Minutes a day", description: "Check this value." });
  expect(minutes.getAttribute("aria-invalid")).toBe("true");
  expect(button("Continue").disabled).toBe(false);

  // Correcting one field clears its own message and leaves the other's.
  await dom.user.type(goal, "Finish Walden");
  expect(dom.screen.queryByText("Complete this field.")).toBeNull();
  expect(dom.screen.getByText("Check this value.")).toBeDefined();

  await dom.user.clear(minutes);
  await dom.user.type(minutes, "60");
  await dom.user.click(button("Continue"));
  expect(answers).toEqual([{ id: "ask-1", answer: { values: { goal: "Finish Walden", minutes: 60 } } }]);
});

test("every kind of field sends what the reader sees in it, starting from the suggested values", async () => {
  const answers = await show(
    form([
      { id: "goal", kind: "text", label: "Goal", value: "Read more" },
      { id: "why", kind: "textarea", label: "Why" },
      { id: "minutes", kind: "number", label: "Minutes a day", value: 0 },
      {
        id: "pace",
        kind: "select",
        label: "Pace",
        options: [
          { value: "slow", label: "Slowly" },
          { value: "fast", label: "Quickly" },
        ],
      },
      { id: "weekends", kind: "checkbox", label: "Weekends too", value: true },
      { id: "remind", kind: "checkbox", label: "Remind me" },
    ]),
  );
  expect(dom.screen.getByRole<HTMLInputElement>("textbox", { name: "Goal" }).value).toBe("Read more");
  expect(dom.screen.getByRole<HTMLInputElement>("spinbutton", { name: "Minutes a day" }).value).toBe("0");
  await dom.user.type(dom.screen.getByRole("textbox", { name: "Why" }), "For the quiet");
  await dom.user.click(dom.screen.getByRole("combobox", { name: "Pace" }));
  await dom.user.click(dom.screen.getByRole("option", { name: "Quickly" }));
  await dom.user.click(dom.screen.getByRole("checkbox", { name: "Weekends too" }));
  await dom.user.click(dom.screen.getByRole("checkbox", { name: "Remind me" }));
  await dom.user.click(button("Continue"));
  expect(answers[0]!.answer).toEqual({
    values: { goal: "Read more", why: "For the quiet", minutes: 0, pace: "fast", weekends: false, remind: true },
  });
});

test("fields left empty are sent as no answer, not as zero or an empty text", async () => {
  const answers = await show(
    form([
      { id: "note", kind: "text", label: "Note" },
      { id: "minutes", kind: "number", label: "Minutes a day" },
      { id: "remind", kind: "checkbox", label: "Remind me" },
    ]),
  );
  await dom.user.click(button("Continue"));
  expect(answers[0]!.answer).toEqual({ values: { note: null, minutes: null, remind: false } });
});

test("a sent form cannot be sent again, unless the turn did not take it", async () => {
  const answers = await show(form([{ id: "note", kind: "text", label: "Note" }]));
  await dom.user.click(button("Skip"));
  expect(answers).toEqual([{ id: "ask-1", answer: { cancelled: true } }]);
  expect(button("Skip").disabled).toBe(true);
  expect(button("Continue").disabled).toBe(true);
  await dom.user.type(dom.screen.getByRole("textbox", { name: "Note" }), "late{Enter}");
  expect(answers).toHaveLength(1);
});

test("a form the turn refused can be sent again", async () => {
  const answers = await show(form([{ id: "note", kind: "text", label: "Note" }]), false);
  await dom.user.click(button("Continue"));
  expect(button("Continue").disabled).toBe(false);
  await dom.user.click(button("Continue"));
  expect(answers).toHaveLength(2);
});

const question = pending({
  ...base,
  kind: "question",
  question: "How should I group these books?",
  options: [
    { id: "theme", label: "By theme", description: "Around the subjects they share." },
    { id: "status", label: "By status" },
  ],
  allowCustom: true,
});

test("a question is answered with a chosen option, once one is chosen", async () => {
  const answers = await show(question);
  expect(dom.screen.getByRole("heading", { name: "How should I group these books?" })).toBeDefined();
  expect(button("Continue").disabled).toBe(true);
  expect(dom.screen.queryByText("Around the subjects they share.")).toBeNull();

  await dom.user.click(button("By theme"));
  expect(dom.screen.getByText("Around the subjects they share.")).toBeDefined();
  await dom.user.click(button("Continue"));
  expect(answers).toEqual([{ id: "ask-1", answer: { optionId: "theme", text: "By theme" } }]);
  expect(button("Continue").disabled).toBe(true);
  expect(button("Skip").disabled).toBe(true);
});

test("a question takes the reader's own words, trimmed, but not blank ones", async () => {
  const answers = await show(question);
  await dom.user.click(button("Something else"));
  const own = dom.screen.getByRole("textbox", { name: "Your answer" });
  await dom.user.type(own, "   {Enter}");
  expect(button("Continue").disabled).toBe(true);
  expect(answers).toEqual([]);
  await dom.user.type(own, "By colour {Enter}");
  expect(answers).toEqual([{ id: "ask-1", answer: { text: "By colour" } }]);
});

test("a question can be skipped, and offers no free answer unless it asked for one", async () => {
  const answers = await show(
    pending({
      ...base,
      kind: "question",
      question: "Which?",
      options: [{ id: "a", label: "First" }],
      allowCustom: false,
    }),
    false,
  );
  expect(button("First")).toBeDefined();
  expect(dom.screen.queryByRole("button", { name: "Something else" })).toBeNull();
  await dom.user.click(button("Skip"));
  expect(answers).toEqual([{ id: "ask-1", answer: { cancelled: true } }]);
  expect(button("Skip").disabled).toBe(false);
});

const permission = (action: "delete-book" | "reveal-spoilers", taken = true) =>
  show(pending({ ...base, kind: "permission", action, subject: "Walden" }), taken);

test("a permission says what it would do to what, and sends the reader's choice", async () => {
  const answers = await permission("delete-book");
  expect(dom.screen.getByRole("heading", { name: "Delete “Walden” from your shelf?" })).toBeDefined();
  await dom.user.click(button("Keep it"));
  expect(answers).toEqual([{ id: "ask-1", answer: { optionId: "decline", text: "Declined" } }]);
  expect(button("Delete book").disabled).toBe(true);
  expect(button("Keep it").disabled).toBe(true);
});

test("a permission the turn did not take can be given again", async () => {
  const answers = await permission("delete-book", false);
  await dom.user.click(button("Delete book"));
  expect(answers).toEqual([{ id: "ask-1", answer: { optionId: "approve", text: "Approved" } }]);
  expect(button("Delete book").disabled).toBe(false);
});

test("settled answers keep their question, and open to what was answered", async () => {
  const cases: Array<[ChatInteractionPart, string, string]> = [
    [{ ...question, state: "answered", answer: { text: "By colour" } }, "Answered", "a: By colour"],
    [{ ...question, state: "answered", answer: {} }, "Answered", "a: Answered"],
    [{ ...question, state: "cancelled" }, "Skipped", "a: Skipped"],
    [{ ...question, state: "answered", answer: { cancelled: true } }, "Skipped", "a: Skipped"],
    [
      { ...form(plan), state: "answered", answer: { values: { goal: "Finish", minutes: null } } },
      "Answered",
      "a: Goal: Finish Minutes a day: -",
    ],
    [
      {
        ...pending({ ...base, kind: "permission", action: "delete-book", subject: "Walden" }),
        state: "answered",
        answer: { optionId: "decline", text: "Declined" },
      },
      "Not approved",
      "a: Not approved",
    ],
    [
      {
        ...pending({ ...base, kind: "permission", action: "delete-book", subject: "Walden" }),
        state: "answered",
        answer: { optionId: "approve", text: "Approved" },
      },
      "Approved",
      "a: Approved",
    ],
  ];
  for (const [index, [part, status, answer]] of cases.entries()) {
    await dom.render(<ChatInteractionPrompt key={index} part={part} />);
    const title =
      part.request.kind === "question"
        ? "How should I group these books?"
        : part.request.kind === "form"
          ? "Reading plan"
          : "Delete “Walden” from your shelf?";
    const summary = dom.screen.getByRole("button", { name: `${status} · ${title}` });
    expect(summary.getAttribute("aria-expanded")).toBe("false");
    expect(dom.screen.queryByRole("blockquote")).toBeNull();
    await dom.user.click(summary);
    const said = dom.screen.getByRole("blockquote").textContent!.replace(/\s+/g, " ");
    expect(said).toBe(`q: ${title}${answer}`);
    await dom.user.click(summary);
    expect(dom.screen.queryByRole("blockquote")).toBeNull();
  }
});
