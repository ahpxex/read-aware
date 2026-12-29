import { afterAll, beforeAll, describe, test } from "bun:test";
import { expect, type LaunchedApp } from "@ahpx/understudy";
import { launchReadAware } from "./readaware";
import { goTo } from "./ui";

describe("a fresh install", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware({
      // Asked before a model is connected.
      errors: [/AI is not configured/],
    });
  });
  afterAll(() => app?.close());

  test("invites the first import", async () => {
    await expect(app.getByText("Import your first book")).toBeVisible();
    await expect(app.getByRole("button", { name: "Import", exact: true }).first()).toBeEnabled();
  });

  test("switches between the primary sections", async () => {
    await goTo(app, "Notes");
    await expect(app.getByRole("heading", { name: "Highlights & notes", level: 1 })).toBeVisible();
    await goTo(app, "Library");
    await expect(app.getByText("Import your first book")).toBeVisible();
  });

  test("has no reading stats yet", async () => {
    await app.getByRole("button", { name: "Reading stats" }).click();
    await expect(app.getByRole("heading", { name: "No reading yet" })).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(app.getByRole("heading", { name: "No reading yet" })).toHaveCount(0);
  });

  test("says that the agent needs an AI, with the way to choose one, before anything is asked", async () => {
    await goTo(app, "Agent");
    await expect(app.getByText("AI isn’t set up yet")).toBeVisible();
    await app.getByRole("main").getByRole("button", { name: "Open settings" }).click();
    const settings = app.getByRole("dialog", { name: "Settings" });
    await expect(settings.getByRole("heading", { name: "AI", level: 1 })).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
    await goTo(app, "Library");
  });

  test("asks for an API key before the agent can answer", async () => {
    await goTo(app, "Agent");
    const message = app.getByRole("textbox", { name: "Message" });
    const send = app.getByRole("button", { name: "Send" });
    await expect(send).toBeDisabled();
    await message.fill("Hello");
    await expect(send).toBeEnabled();
    await send.click();
    const failure = app.getByRole("alert").filter({ hasText: "Generation failed" });
    await expect(failure).toContainText("AI isn’t set up yet — add an API key to start chatting.");
    await failure.getByRole("button", { name: "Open settings" }).click();
    const settings = app.getByRole("dialog", { name: "Settings" });
    await expect(settings.getByRole("heading", { name: "AI", level: 1 })).toBeVisible();
    await app.keyboard.press("Escape");
    await goTo(app, "Library");
  });
});
