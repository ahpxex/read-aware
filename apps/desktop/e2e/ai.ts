/**
 * ReadAware's AI features against the fake model: connecting it through the
 * settings, telling the app's requests apart, and answering the work the app
 * hands the model besides the reader's questions.
 */
import { type App, expect, type Locator } from "@ahpx/understudy";
import { type ChatRequest, FAKE_API_KEY, FAKE_MODEL_ID, type FakeModel, lastUserText, systemText } from "./fake-model";
import { openModelSettings } from "./ui";

/** The prompt the settings' connection test sends. */
export const CONNECTION_TEST_PROMPT = 'Reply with the single word "ok".';

/** Requests whose system prompt starts with `prefix`. */
export function systemStarts(prefix: string): (request: ChatRequest) => boolean {
  return (request) => systemText(request).startsWith(prefix);
}

/** The agent of the Agent page, across the whole shelf. */
export const isLibrarian = systemStarts("You are ReadAware's librarian across the user's whole shelf.");
/** The agent of a book's chat panel. */
export const isCompanion = systemStarts("You are ReadAware's reading companion inside one specific book.");
/** Naming a conversation for the list of conversations. */
export const isTitleRequest = systemStarts("You name a conversation between a reader and their reading assistant");
/** Extracting long-term memories from an exchange. */
export const isMemoryExtraction = systemStarts("You maintain a reader's long-term memory for a reading app.");

/**
 * Answers the work the app hands the model besides the reader's questions:
 * naming conversations, extracting memories, folding the conversation summary,
 * classifying a book and digesting its chapters. Tests override these with
 * their own rules where they check that work.
 */
export function answerBackgroundWork(model: FakeModel): void {
  model.respond(isTitleRequest, { text: "Reading questions" });
  model.respond(isMemoryExtraction, { text: JSON.stringify({ new: [], reinforced: [] }) });
  model.respond(systemStarts("You maintain a rolling summary of one conversation"), {
    text: "The reader asked about their books.",
  });
  model.respond(systemStarts("You classify ONE book for a reading companion"), {
    text: JSON.stringify({ narrativity: "expository", spoilerSensitive: false, confidence: 0.9 }),
  });
  model.respond(systemStarts("You maintain a reading companion's per-book memory."), {
    text: JSON.stringify({ summary: "The chapter introduces its subject.", characters: [], relations: [] }),
  });
}

/**
 * Connects the app to the fake model as a custom OpenAI-compatible provider,
 * the way a reader does: Settings → AI, then Test Connection.
 */
export async function connectModel(
  app: App,
  model: FakeModel,
  /** How a phone gets to the settings, and to this computer. */
  {
    open = openModelSettings,
    baseUrl = model.baseUrl,
    asks = false,
  }: {
    open?: (app: App) => Promise<Locator>;
    baseUrl?: string;
    /** Whether this build asks before the first text goes to a provider, as the App Store wants it. */
    asks?: boolean;
  } = {},
): Promise<void> {
  model.respond((request) => lastUserText(request) === CONNECTION_TEST_PROMPT, { text: "ok" });
  const settings = await open(app);
  await settings.getByRole("combobox", { name: "AI Provider" }).click();
  await app.getByRole("option", { name: "Custom (OpenAI-compatible)" }).click();
  await settings.getByRole("textbox", { name: "Custom Base URL" }).fill(baseUrl);
  await expect(settings.getByRole("combobox", { name: "API format" })).toContainText("Chat Completions");
  await settings.getByRole("textbox", { name: "API Key", exact: true }).fill(FAKE_API_KEY);
  await settings.getByRole("textbox", { name: "Primary model" }).fill(FAKE_MODEL_ID);
  await settings.getByRole("button", { name: "Test Connection", exact: true }).click();
  if (asks) await app.getByRole("button", { name: "Allow", exact: true }).click();
  await expect(settings.getByRole("status")).toHaveText("Test successful! Response: “ok”");
  await settings.getByRole("button", { name: "Close settings" }).click();
  await expect(settings).toHaveCount(0);
}

/**
 * Starts a new conversation on the Agent page from one that has messages, and
 * waits until the page shows it: the switch lands once the selection is
 * stored, and until then the composer still belongs to the old conversation
 * (see docs/development/e2e-testing.md, known issues).
 */
export async function startNewConversation(app: App): Promise<void> {
  const messages = app.getByRole("main").getByRole("button", { name: "Copy message" });
  await expect(messages.first()).toBeVisible();
  await app.getByRole("button", { name: "New conversation" }).click();
  await expect(messages).toHaveCount(0);
}
