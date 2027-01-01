/** What a conversation offers besides question and answer: the agent's own questions, pictures, links, thoughts, and the list of conversations. */
import { afterAll, beforeAll, describe, expect as assert } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type LaunchedApp, type Locator, test } from "@ahpx/understudy";
import {
  answerBackgroundWork,
  connectModel,
  isCompanion,
  isLibrarian,
  isTitleRequest,
  startNewConversation,
} from "./ai";
import { copiedTexts, standInForClipboard } from "./clipboard";
import {
  type ChatRequest,
  FakeModel,
  hasToolResult,
  lastUserText,
  type Reply,
  systemText,
  toolResult,
} from "./fake-model";
import { png } from "./images";
import { launchReadAware } from "./readaware";
import {
  BOOKS,
  closeSettings,
  DILEMMA,
  goTo,
  goToChapter3,
  installPluginFolder,
  leaveReader,
  openBook,
  selectPassage,
} from "./ui";

const asks = (question: string) => (request: ChatRequest) =>
  isLibrarian(request) && lastUserText(request).includes(question);

const says = (place: Locator, text: string) => place.getByRole("paragraph").filter({ hasText: text });

/** Chooses files in the composer's hidden file field, as its picker would. */
async function chooseImages(field: Locator, names: string[]): Promise<void> {
  const files = names.map((name) => ({ name, data: Buffer.from(png(160, 120, [40, 90, 60])).toString("base64") }));
  await field.evaluate((element, files) => {
    const chosen = new DataTransfer();
    for (const { name, data } of files) {
      const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
      chosen.items.add(new File([bytes], name, { type: "image/png" }));
    }
    (element as HTMLInputElement).files = chosen.files;
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }, files);
}

async function pasteImage(field: Locator, name: string): Promise<void> {
  await field.evaluate(
    (element, { name, data }) => {
      const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
      const pasted = new DataTransfer();
      pasted.items.add(new File([bytes], name, { type: "image/png" }));
      element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: pasted }));
    },
    { name, data: Buffer.from(png(160, 120, [120, 40, 40])).toString("base64") },
  );
}

describe("a conversation on the Agent page", () => {
  let app: LaunchedApp;
  let main: Locator;
  const model = FakeModel.start();
  answerBackgroundWork(model);

  /**
   * Asks in a new conversation; the model calls `tool`, which it looks up first
   * unless every request offers it, and then says what `then` makes of its result.
   */
  async function askThroughTool(
    question: string,
    tool: { name: string; arguments: Record<string, unknown>; thought?: string },
    then: Reply | ((request: ChatRequest) => Reply),
  ): Promise<void> {
    const asked = asks(question);
    const { thought, ...call } = tool;
    model.respond((request) => asked(request) && !hasToolResult(request, tool.name), {
      toolCalls: [{ name: "get_host_capabilities", arguments: { catalog: "tools", query: tool.name } }],
    });
    model.respond(
      (request) => asked(request) && request.tools.includes(tool.name) && !hasToolResult(request, tool.name),
      { toolCalls: [call], thought },
    );
    model.respond((request) => asked(request) && hasToolResult(request, tool.name), then);
    await ask(question);
  }
  async function ask(question: string): Promise<void> {
    await startNewConversation(app);
    await main.getByRole("textbox", { name: "Message" }).fill(question);
    await main.getByRole("button", { name: "Send" }).click();
  }
  /** What the tool `name` told the model in answer to `question`. */
  const told = (question: string, name: string) => {
    const request = model.requests.filter(asks(question)).at(-1);
    return JSON.parse((request && toolResult(request, name)) ?? "null") as unknown;
  };

  beforeAll(async () => {
    app = await launchReadAware({ library: [BOOKS.refactoring.file, BOOKS.berger.file] });
    await standInForClipboard(app);
    main = app.getByRole("main");
    await connectModel(app, model);
  });
  afterAll(async () => {
    await app?.close();
    await model.stop();
  });

  test("a suggestion becomes the message, to be changed before it is sent", async () => {
    await goTo(app, "Agent");
    const field = main.getByRole("textbox", { name: "Message" });
    const suggestion = main.getByRole("listitem").getByRole("button").first();
    const words = await suggestion.innerText();
    await suggestion.click();
    await expect(field).toHaveValue(words);
    await expect(field).toBeFocused();
    await field.fill("Good morning.");
    model.respond(asks("Good morning."), { text: "Good morning to you." });
    await field.press("Enter");
    await expect(says(main, "Good morning to you.")).toBeVisible();
  });

  test("asked for it, saves what it knows about the reader as a file for another AI", async () => {
    const question = "Save my reader profile as a file I can give to another AI.";
    const files = mkdtempSync(join(tmpdir(), "readaware-e2e-context-"));
    const target = join(files, "profile.json");
    const kind = "user_profile_context";
    const use = (name: string, request: Record<string, unknown>): Reply => ({
      toolCalls: [{ name, arguments: { request } }],
    });
    const result = (request: ChatRequest, name: string) =>
      JSON.parse(toolResult(request, name) ?? "null") as { bundle: { version: string }; resource?: { id: string } };
    // Assembled, then sealed, then saved where the reader says.
    model.respond(asks(question), (request) => {
      if (!request.tools.includes("manage_context_bundle"))
        return {
          toolCalls: [
            { name: "get_host_capabilities", arguments: { catalog: "tools", query: "manage_context_bundle" } },
          ],
        };
      if (!hasToolResult(request, "manage_context_bundle"))
        return use("manage_context_bundle", { operation: "capture", kind });
      const { bundle, resource } = result(request, "manage_context_bundle");
      if (!resource) return use("manage_context_bundle", { operation: "export", kind, version: bundle.version });
      if (!request.tools.includes("manage_resource"))
        return {
          toolCalls: [{ name: "get_host_capabilities", arguments: { catalog: "tools", query: "manage_resource" } }],
        };
      if (!hasToolResult(request, "manage_resource"))
        return use("manage_resource", { operation: "save", id: resource.id });
      return { text: "Your profile is saved." };
    });
    try {
      await app.standIns.queue("dialog.save", target);
      await ask(question);
      await expect(says(main, "Your profile is saved.")).toBeVisible({ timeout: 30_000 });
      const bundle = JSON.parse(readFileSync(target, "utf8")) as { version: string };
      assert(bundle.version).toMatch(/^cb1:[0-9a-f]{64}$/);
      const { request } = await app.standIns.waitForRequest("dialog.save");
      assert(request.defaultPath).toBe(`${kind}-${bundle.version.slice(4)}.json`);
    } finally {
      rmSync(files, { recursive: true, force: true });
    }
  });

  test("the agent's question is answered with a choice, with other words, or not at all", async () => {
    const options = [
      { id: "short", label: "A short one", description: "Under two hundred pages." },
      { id: "long", label: "A long one", description: "Something for the winter." },
    ];
    const askUser = { name: "ask_user", arguments: { question: "How long may it be?", options } };

    const chosen = "Pick my next book, by length.";
    await askThroughTool(chosen, askUser, { text: "A long one it is." });
    const go = main.getByRole("button", { name: "Continue" });
    await expect(go).toBeDisabled();
    await main.getByRole("button", { name: "A long one", exact: true }).click();
    await expect(main.getByText("Something for the winter.")).toBeVisible();
    await go.click();
    await expect(says(main, "A long one it is.")).toBeVisible();
    assert(told(chosen, "ask_user")).toEqual({ answered: true, optionId: "long", answer: "A long one" });
    // What was asked and answered folds away and is there to look up.
    const settled = main.getByRole("button", { name: "Answered · How long may it be?" });
    await settled.click();
    await expect(settled).toHaveAttribute("aria-expanded", "true");
    await expect(main.getByText("a: A long one")).toBeVisible();

    const custom = "Pick my next book, whatever its length.";
    await askThroughTool(custom, askUser, { text: "Any length, then." });
    await main.getByRole("button", { name: "Something else" }).click();
    await expect(go).toBeDisabled();
    await main.getByRole("textbox", { name: "Your answer" }).fill("I do not mind");
    await go.click();
    await expect(says(main, "Any length, then.")).toBeVisible();
    assert(told(custom, "ask_user")).toMatchObject({ answered: true, answer: "I do not mind" });

    const skipped = "Pick my next book, and do not ask.";
    await askThroughTool(skipped, askUser, { text: "Then I will not pick." });
    await main.getByRole("button", { name: "Skip" }).click();
    await expect(says(main, "Then I will not pick.")).toBeVisible();
    assert(told(skipped, "ask_user")).toMatchObject({ answered: false });
    await expect(main.getByRole("button", { name: "Skipped · How long may it be?" })).toBeVisible();
  });

  test("several answers are given in a form, which says what is missing", async () => {
    const form = {
      name: "ask_user_form",
      arguments: {
        title: "Your reading plan",
        fields: [
          { id: "goal", label: "Goal", kind: "text", required: true },
          { id: "why", label: "Why", kind: "textarea" },
          { id: "books", label: "Books a month", kind: "number", min: 1, max: 9, required: true },
          {
            id: "when",
            label: "When",
            kind: "select",
            options: [
              { value: "am", label: "Mornings" },
              { value: "pm", label: "Evenings" },
            ],
          },
          { id: "remind", label: "Remind me", kind: "checkbox" },
        ],
      },
    };
    const filled = "Make me a reading plan.";
    await askThroughTool(filled, form, { text: "Two books, in the evenings." });
    const goal = main.getByRole("textbox", { name: "Goal" });
    const go = main.getByRole("button", { name: "Continue" });
    await go.click();
    await expect(goal).toHaveAttribute("aria-invalid", "true");
    await expect(main.getByText("Complete this field.").first()).toBeVisible();
    await goal.fill("Read more novels");
    await main.getByRole("textbox", { name: "Why" }).fill("For the winter");
    const books = main.getByRole("spinbutton", { name: "Books a month" });
    await books.fill("20");
    await go.click();
    await expect(main.getByText("Check this value.")).toBeVisible();
    await books.fill("2");
    await main.getByRole("combobox", { name: "When" }).click();
    await app.getByRole("option", { name: "Evenings" }).click();
    await main.getByRole("checkbox", { name: "Remind me" }).click();
    await go.click();
    await expect(says(main, "Two books, in the evenings.")).toBeVisible();
    assert(told(filled, "ask_user_form")).toEqual({
      answered: true,
      values: { goal: "Read more novels", why: "For the winter", books: 2, when: "pm", remind: true },
    });

    const skipped = "Make me another reading plan.";
    await askThroughTool(skipped, form, { text: "Another time, then." });
    await main.getByRole("button", { name: "Skip" }).click();
    await expect(says(main, "Another time, then.")).toBeVisible();
    assert(told(skipped, "ask_user_form")).toMatchObject({ answered: false });
  });

  test("what the agent would delete is deleted only once the reader allows it", async () => {
    const collections = () => app.invoke<{ id: string; name: string }[]>("library_list_collections");
    await askThroughTool(
      "Make a collection for winter.",
      { name: "manage_collection", arguments: { action: "create", name: "Winter" } },
      { text: "There it is." },
    );
    await expect(says(main, "There it is.")).toBeVisible();
    const winter = (await collections()).find((one) => one.name === "Winter")?.id;
    const remove = { name: "delete_collection", arguments: { collectionId: winter } };

    await askThroughTool("Drop the winter collection.", remove, { text: "It stays." });
    await expect(main.getByRole("heading", { name: "Delete the collection “Winter”?" })).toBeVisible();
    await main.getByRole("button", { name: "Keep it" }).click();
    await expect(says(main, "It stays.")).toBeVisible();
    await expect(main.getByRole("button", { name: /^Not approved · Delete the collection/ })).toBeVisible();
    assert((await collections()).map((one) => one.name)).toContain("Winter");

    await askThroughTool("Drop the winter collection now.", remove, { text: "It is gone." });
    await main.getByRole("button", { name: "Delete collection" }).click();
    await expect(says(main, "It is gone.")).toBeVisible();
    await expect(main.getByRole("button", { name: /^Approved · Delete the collection/ })).toBeVisible();
    assert((await collections()).map((one) => one.name)).not.toContain("Winter");
  });

  test("the thought behind an answer is folded away, and read when asked for", async () => {
    await askThroughTool(
      "How many books do I have?",
      { name: "list_books", arguments: {}, thought: "I should count the shelf before I speak." },
      { text: "Two of them." },
    );
    await expect(says(main, "Two of them.")).toBeVisible();
    await main.getByRole("button", { name: "1 tool call", exact: true }).click();
    const thought = main.getByText("I should count the shelf before I speak.");
    await expect(thought).toHaveCount(0);
    const disclosure = main.getByRole("button", { name: "Thought process" });
    await disclosure.click();
    await expect(thought).toBeVisible();
    await disclosure.click();
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
  });

  test("an answer is set in parts: its bold lines are headings, its lists hang, and a quotation hangs one mark", async () => {
    const question = "Was it greed?";
    model.respond(asks(question), {
      text: [
        "The author has just been through a dry year, and then says:",
        "",
        '> "Greed is there every year. What changed is the harvest."',
        "> — The Price of Bread",
        "",
        "**Where I agree**",
        "- **It is about causes.** A price that moved needs a cause that moved too, and a merchant who would like to earn more is there in the good years just as he is there in the bad ones, when flour is dear.",
        "- Greed is no such cause.",
        "",
        "**Where I do not**",
        "Whoever can hold grain back can also move its price.",
      ].join("\n"),
    });
    await ask(question);
    await expect(says(main, "Whoever can hold grain back")).toBeVisible();
    for (const name of ["Where I agree", "Where I do not"])
      await expect(main.getByRole("heading", { name })).toBeVisible();

    const set = await main.evaluate((page) => {
      const lines = (element: Element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return [...range.getClientRects()].filter((rect) => rect.width > 1);
      };
      const box = (element?: Element | null) => element!.getBoundingClientRect();
      const heading = [...page.querySelectorAll("h4")].find((each) => each.textContent === "Where I agree");
      const list = heading!.nextElementSibling!;
      const item = lines(list.firstElementChild!);
      const first = Math.min(...item.map((rect) => rect.top));
      const quote = page.querySelector("blockquote")!;
      return {
        firstLine: Math.min(...item.filter((rect) => rect.top < first + 8).map((rect) => rect.left)),
        otherLines: item.filter((rect) => rect.top > first + 16).map((rect) => Math.round(rect.left)),
        above: box(heading).top - box(heading!.previousElementSibling).bottom,
        below: box(list).top - box(heading).bottom,
        quoteMark: getComputedStyle(quote, "::before").content,
        quoteFrame: getComputedStyle(quote).borderWidth,
        quoteIsGray:
          getComputedStyle(quote.querySelector("p") ?? quote).color !== getComputedStyle(quote.parentElement!).color,
        quoteShown: quote.innerText.trim(),
        quotePadding: lines(quote)[0]!.left - box(quote).left,
      };
    });
    assert(set.otherLines.length).toBeGreaterThan(0);
    for (const left of set.otherLines) assert(Math.abs(left - set.firstLine)).toBeLessThanOrEqual(1);
    assert(set.above).toBeGreaterThan(set.below * 3);
    assert(set.quotePadding).toBeGreaterThan(8);
    assert(set.quoteMark).toContain("“");
    assert(set.quoteIsGray).toBe(true);
    assert(set.quoteFrame).toBe("0px");
    assert(set.quoteShown).toBe("Greed is there every year. What changed is the harvest.\n— The Price of Bread");
  });

  test("pictures are chosen or pasted, looked at, taken back, and sent with the question", async () => {
    await startNewConversation(app);
    const field = main.getByRole("textbox", { name: "Message" });
    // The picker's own field: hidden, so no role leads to it.
    await chooseImages(main.locator('input[type="file"]'), ["leaf.png", "tree.png"]);
    const picture = (name: string) => main.getByRole("button", { name: `Open image: ${name}` });
    for (const name of ["leaf.png", "tree.png"]) await expect(picture(name)).toBeVisible();
    await pasteImage(field, "moss.png");
    await expect(picture("moss.png")).toBeVisible();
    await main.getByRole("button", { name: "Remove image" }).first().click();
    await expect(picture("leaf.png")).toHaveCount(0);

    await picture("tree.png").click();
    const viewer = app.getByRole("dialog", { name: "tree.png" });
    await expect(viewer).toBeVisible();
    await viewer.getByRole("button", { name: "Close image viewer" }).click();
    await expect(viewer).toHaveCount(0);

    const question = "What grows here?";
    model.respond(asks(question), { text: "A tree, with moss on it." });
    await field.fill(question);
    await field.press("Enter");
    await expect(says(main, "A tree, with moss on it.")).toBeVisible();
    await expect(main.getByRole("button", { name: "Remove image" })).toHaveCount(0);
    await expect(picture("moss.png")).toBeVisible();
    // A custom service's models take words only: the model is told that pictures came, and to say it sees none.
    const sent = model.requests.filter(asks(question)).at(-1) as ChatRequest;
    assert(lastUserText(sent)).toContain("Images were supplied, but this model has no vision input support.");
    assert(JSON.stringify(sent.body)).not.toContain("data:image/");
  });

  test("a message is copied, and an edit given up changes nothing", async () => {
    const question = "Say something short.";
    model.respond(asks(question), { text: "Something **short**." });
    await ask(question);
    await expect(says(main, "Something short.")).toBeVisible();
    const copies = main.getByRole("button", { name: "Copy message" });
    await copies.first().click();
    await copies.last().click();
    await expect(async () => assert(await copiedTexts(app)).toEqual([question, "Something **short**."])).toPass();

    const before = model.requests.length;
    const editor = main.getByRole("textbox", { name: "Edit your message" });
    for (const giveUp of [() => main.getByRole("button", { name: "Cancel" }).click(), () => editor.press("Escape")]) {
      await main.getByRole("button", { name: "Edit message" }).click();
      await editor.fill("Say something long.");
      await giveUp();
      await expect(editor).toHaveCount(0);
      await expect(main.getByText(question)).toBeVisible();
    }
    await expect(says(main, "Something short.")).toBeVisible();
    assert(model.requests.slice(before).filter(isLibrarian)).toEqual([]);
  });

  test("a link in an answer is shown before it is opened", async () => {
    const url = "https://example.com/refactoring";
    const question = "Where can I read more?";
    const written = Promise.withResolvers<void>();
    model.respond(
      asks(question),
      { text: `See [the catalog](${url}), and whatever else you find.` },
      { finishAfter: written.promise },
    );
    await ask(question);
    const link = main.getByRole("link", { name: "the catalog" });
    const dialog = app.getByRole("dialog", { name: "Open external link?" });
    await link.click();
    await expect(dialog.getByText(url)).toBeVisible();
    // The answer is finished behind the question, which stays.
    written.resolve();
    await expect(main.getByRole("button", { name: "Regenerate response" })).toBeVisible();
    await expect(dialog.getByText(url)).toBeVisible();
    await dialog.getByRole("button", { name: "Copy link" }).click();
    await expect(async () => assert(await copiedTexts(app)).toEqual([url])).toPass();
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toHaveCount(0);

    await link.click();
    await app.standIns.queue("opener.url", true);
    await dialog.getByRole("link", { name: "Open link" }).click();
    const { request } = await app.standIns.waitForRequest("opener.url");
    assert((request as { url: string }).url).toBe(url);
    await expect(dialog).toHaveCount(0);
  });

  test("conversations are searched, opened with the keyboard and deleted from their list", async () => {
    for (const [question, title] of [
      ["Tell me about foxes.", "Of foxes"],
      ["Tell me about owls.", "Of owls"],
      ["Tell me about bears.", "Of bears"],
    ]) {
      model.respond((request) => isTitleRequest(request) && lastUserText(request).includes(question), { text: title });
      model.respond(asks(question), { text: `${title}, then.` });
      await ask(question);
      await expect(says(main, `${title}, then.`)).toBeVisible();
    }
    const threads = async () => {
      await app.getByRole("button", { name: "Conversations" }).click();
      return app.getByRole("combobox", { name: "Search conversations" });
    };
    const row = (title: string) => app.getByRole("option", { name: new RegExp(`^${title}`) });

    let search = await threads();
    await expect(row("Of foxes")).toBeVisible();
    await search.fill("no such conversation");
    await expect(app.getByText("No conversations match “no such conversation”.")).toBeVisible();
    // A title was made for it, and the reader's own words find it too.
    await search.fill("about owls");
    await expect(row("Of owls")).toBeVisible();
    await expect(row("Of foxes")).toHaveCount(0);
    await search.press("Enter");
    await expect(says(main, "Of owls, then.")).toBeVisible();

    search = await threads();
    await search.fill("Tell me about");
    await expect(app.getByRole("option")).toHaveCount(3);
    await search.press("ArrowDown");
    await search.press("ArrowDown");
    await search.press("Enter");
    await expect(says(main, "Of foxes, then.")).toBeVisible();

    search = await threads();
    await search.fill("Of bears");
    // The pointer's own button: the keyboard has Shift+Delete, so it has no role to find it by.
    await app.locator('[aria-label="Delete conversation"]').click();
    await expect(row("Of bears")).toHaveCount(0);
    // It can be had back: the conversation as it was, under its own title.
    await app.getByRole("button", { name: "Undo" }).click();
    await expect(row("Of bears")).toBeVisible();
    await row("Of bears").click();
    await expect(says(main, "Of bears, then.")).toBeVisible();
    search = await threads();
    await search.fill("Of foxes");
    await search.press("Enter");
    await expect(says(main, "Of foxes, then.")).toBeVisible();
    search = await threads();
    await search.fill("Of owls");
    await expect(row("Of owls")).toBeVisible();
    await search.press("Shift+Delete");
    await expect(row("Of owls")).toHaveCount(0);
    await search.press("Escape");
    // The one on the page was not touched.
    await expect(says(main, "Of foxes, then.")).toBeVisible();
  });

  test("the passage and the words a message is about are taken back before it is sent", async () => {
    await goTo(app, "Library");
    await openBook(app, BOOKS.refactoring.title);
    await goToChapter3(app);
    const chat = app.getByRole("region", { name: "Chat" });
    const field = chat.getByRole("textbox", { name: "Message" });
    const about = (question: string) => (request: ChatRequest) =>
      isCompanion(request) && lastUserText(request).includes(question);
    await selectPassage(app, DILEMMA, "the dilemma");
    await app.getByRole("button", { name: "Talk this over" }).click();
    await expect(chat.getByText("the dilemma")).toBeVisible();
    await chat.getByRole("button", { name: "Remove passage" }).click();
    await expect(chat.getByText("the dilemma")).toHaveCount(0);

    model.respond(about("What is this book about?"), { text: "It is about small steps." });
    await field.fill("What is this book about?");
    await field.press("Enter");
    await expect(says(chat, "It is about small steps.")).toBeVisible();
    assert(lastUserText(model.requests.filter(about("What is this book about?")).at(-1) as ChatRequest)).not.toContain(
      "the dilemma",
    );

    // The words of an answer can be replied to once it is finished.
    await expect(chat.getByRole("button", { name: "Regenerate response" })).toBeVisible();
    await says(chat, "It is about small steps.").selectText({ text: "small steps" });
    await app.getByRole("button", { name: "Reply to this" }).click();
    const quote = chat.getByRole("button", { name: "Remove quote" });
    await expect(quote).toBeVisible();
    await quote.click();
    await expect(quote).toHaveCount(0);
  });

  test("what a plugin proposes to ask is the reader's to take, to send or to wave away", async () => {
    const question = "What should I read after this one?";
    await leaveReader(app);
    const settings = await installPluginFolder(app, join(import.meta.dir, "asking-plugin"), "Asking Specimen");
    await expect(settings.getByRole("switch", { name: "Enable Asking Specimen", exact: true })).toBeChecked();
    await closeSettings(app);
    await goTo(app, "Agent");
    await startNewConversation(app);
    const propose = async (command: string) => {
      // On this page the shortcut searches the conversations; the button searches everything.
      await app.getByRole("button", { name: "Search", exact: true }).click();
      const palette = app.getByRole("dialog", { name: "Search everything…" });
      await palette.getByRole("combobox").fill(command);
      await palette.getByRole("option", { name: new RegExp(`^${command}`) }).click();
      await expect(palette).toHaveCount(0);
    };
    const field = main.getByRole("textbox", { name: "Message" });

    await propose("Propose a draft");
    const draft = main.getByRole("region", { name: "Use draft" });
    await expect(draft).toContainText("Asking Specimen");
    await expect(draft).toContainText(question);
    await draft.getByRole("button", { name: "Dismiss request" }).click();
    await expect(draft).toHaveCount(0);
    await expect(field).toHaveValue("");
    await propose("Propose a draft");
    await draft.getByRole("button", { name: "Use draft" }).click();
    await expect(field).toHaveValue(question);
    await expect(draft).toHaveCount(0);
    await field.fill("");

    model.respond(asks(question), { text: "Something shorter." });
    model.respond(asks(question), { text: "Something longer." }, { times: 1 });
    await propose("Propose a message");
    const message = main.getByRole("region", { name: "Send proposed message" });
    await expect(message).toContainText(question);
    // Nothing is asked before the reader says so.
    assert(model.requests.filter(asks(question))).toEqual([]);
    await message.getByRole("button", { name: "Send proposed message" }).click();
    await expect(main.getByText("Something longer.")).toBeVisible();
    // A plugin can propose nothing while an answer is still being written.
    await expect(main.getByRole("button", { name: "Regenerate response" })).toBeVisible();
    await propose("Propose another answer");
    await main
      .getByRole("region", { name: "Retry last message" })
      .getByRole("button", { name: "Retry last message" })
      .click();
    await expect(main.getByText("Something shorter.")).toBeVisible();
    await expect(main.getByText("Something longer.")).toHaveCount(0);
  });

  test("sends the model nothing the tests did not script", () => {
    assert(
      model.unscripted.map((request) => systemText(request).slice(0, 120) || lastUserText(request).slice(0, 120)),
    ).toEqual([]);
  });
});
