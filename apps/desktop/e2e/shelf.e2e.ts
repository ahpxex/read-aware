import { afterAll, beforeAll, describe, test } from "bun:test";
import { expect, type LaunchedApp } from "understudy";
import { launchReadAware } from "./readaware";

describe("an empty library", () => {
  let app: LaunchedApp;
  beforeAll(async () => {
    app = await launchReadAware();
  });
  afterAll(() => app?.close());

  test("invites the first import", async () => {
    await expect(app.getByText("Import your first book")).toBeVisible();
    await expect(app.getByRole("button", { name: "Import", exact: true }).first()).toBeEnabled();
  });

  test("switches between the primary sections", async () => {
    const nav = app.getByRole("navigation", { name: "Primary navigation" });
    await nav.getByRole("button", { name: "Notes" }).click();
    await expect(nav.getByRole("button", { name: "Notes" })).toHaveAttribute("aria-current", "page");
    await nav.getByRole("button", { name: "Library" }).click();
    await expect(nav.getByRole("button", { name: "Library" })).toHaveAttribute("aria-current", "page");
    await expect(app.getByText("Import your first book")).toBeVisible();
  });
});
