/**
 * What the App Store build does that no other build does: it asks before text
 * goes to an AI service, signs in through the system's own sheet with Apple
 * first, sells plans only through the App Store, and lets a reader report a
 * marketplace plugin and open its link.
 */
import { afterAll, beforeAll, describe, expect as assert, test } from "bun:test";
import { type DeviceApp, expect } from "@ahpx/understudy";
import { CONNECTION_TEST_PROMPT } from "../ai";
import { FAKE_API_KEY, FAKE_MODEL_ID, FakeModel, lastUserText } from "../fake-model";
import { LocalRelay } from "../local-relay";
import { IOS_RELAY_ORIGIN, launchReadAwareOnIos, openIosLink } from "../mobile";
import { connectRelayAccount, type RelaySettings } from "../sync";
import { closeSettings, openPhoneSettings, openPhoneSettingsPage, phoneSettings } from "../ui";

const onPhone: RelaySettings = {
  account: (app) => openPhoneSettings(app, "Account"),
  sync: (app) => openPhoneSettings(app, "Data & Sync"),
};

/** What the marketplace lists for these tests, in place of the public registry. */
const REGISTRY = {
  plugins: [
    { id: "night-owl", name: "Night Owl", version: "1.0.0", description: "Darker nights.", author: "Someone" },
    { id: "taken-down", name: "Taken Down", version: "1.0.0", description: "Withdrawn.", author: "Someone" },
  ],
  withdrawn: { revision: 1, plugins: [{ id: "taken-down" }] },
};

/** Answers the page's requests for the marketplace's files here, so no test depends on the public registry. */
async function serveMarketplace(app: DeviceApp): Promise<void> {
  await app.evaluate((registry) => {
    const real = window.fetch;
    const marketplace = /^https:\/\/(?:raw\.githubusercontent\.com|cdn\.jsdelivr\.net)\//;
    const served = (input: RequestInfo | URL, init?: RequestInit) =>
      marketplace.test(input instanceof Request ? input.url : String(input))
        ? Promise.resolve(new Response(registry))
        : real(input, init);
    window.fetch = Object.assign(served, real);
  }, JSON.stringify(REGISTRY));
}

describe("the App Store build", () => {
  let app: DeviceApp;
  let relay: LocalRelay;
  let model: FakeModel;

  beforeAll(async () => {
    relay = await LocalRelay.start();
    model = FakeModel.start();
    app = await launchReadAwareOnIos({ relay: IOS_RELAY_ORIGIN, sellsPlans: true });
    await serveMarketplace(app);
  }, 900_000);

  afterAll(async () => {
    await app?.close();
    await model?.stop();
    await relay?.stop();
  });

  test("asks before the first text goes to an AI service, and sends nothing without a yes", async () => {
    model.respond((request) => lastUserText(request) === CONNECTION_TEST_PROMPT, { text: "ok" });
    const settings = await openPhoneSettingsPage(app, "AI", "Connect a model", "Model");
    await settings.getByRole("combobox", { name: "AI Provider" }).click();
    await app.getByRole("option", { name: "Custom (OpenAI-compatible)" }).click();
    await settings.getByRole("textbox", { name: "Custom Base URL" }).fill(model.baseUrl);
    await settings.getByRole("textbox", { name: "API Key", exact: true }).fill(FAKE_API_KEY);
    await settings.getByRole("textbox", { name: "Primary model" }).fill(FAKE_MODEL_ID);

    const tryIt = settings.getByRole("button", { name: "Test Connection", exact: true });
    const question = app.getByRole("dialog", { name: `Send text to ${new URL(model.baseUrl).host}?` });
    await tryIt.click();
    await expect(question.getByText(/passages from your books/)).toBeVisible();
    await expect(question.getByRole("link", { name: "Privacy Policy" })).toBeVisible();
    await question.getByRole("button", { name: "Don’t allow" }).click();
    await expect(question).toHaveCount(0);
    await expect(settings.getByText(/needs your permission/)).toBeVisible();
    assert(model.requests).toHaveLength(0);

    await tryIt.click();
    await question.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(settings.getByRole("status")).toHaveText("Test successful! Response: “ok”");

    // Once is enough for one service.
    await tryIt.click();
    await expect(async () => assert(model.requests).toHaveLength(2)).toPass();
    await expect(question).toHaveCount(0);
    await closeSettings(app);
  });

  test("offers Apple first among the ways to sign in", async () => {
    const settings = await openPhoneSettings(app, "Account");
    await settings.getByRole("button", { name: "Connect account" }).click();
    const connect = app.getByRole("dialog", { name: "Connect account" });
    await connect.getByRole("button", { name: "Continue", exact: true }).click();
    const doors = connect.getByRole("button", { name: /^Continue with/ });
    await expect(doors).toHaveCount(3);
    await expect(doors.nth(0)).toHaveText("Continue with Apple");
    await expect(doors.nth(1)).toHaveText("Continue with Google");
    await expect(doors.nth(2)).toHaveText("Continue with GitHub");
    await app.keyboard.press("Escape");
    await expect(connect).toHaveCount(0);
    await closeSettings(app);
  });

  test("sells plans through the App Store, and calls none active that the relay does not take", async () => {
    await connectRelayAccount(app, "new", onPhone);
    const settings = await openPhoneSettings(app, "Account");
    await settings.getByRole("button", { name: "See plans" }).click();
    const plans = app.getByRole("dialog", { name: "ReadAware plans" });
    for (const [plan, price] of [
      ["Sync", "$4.99"],
      ["Pro", "$19.99"],
      ["Max", "$49.99"],
    ] as const) {
      const offer = plans.getByRole("listitem", { name: plan });
      await expect(offer.getByText(`${price} a month`)).toBeVisible({ timeout: 30_000 });
      await expect(offer.getByRole("button", { name: `Subscribe to ${plan}` })).toBeEnabled();
    }
    await expect(plans.getByRole("link", { name: "Terms of Use" })).toBeVisible();
    await expect(plans.getByRole("link", { name: "Privacy Policy" })).toBeVisible();
    await expect(plans.getByRole("button", { name: "Restore purchases" })).toBeEnabled();

    // The simulator's purchase goes through, but Apple did not sign it.
    await plans.getByRole("button", { name: "Subscribe to Sync" }).click();
    await expect(app.getByText(/couldn’t confirm it/)).toBeVisible({ timeout: 30_000 });
    await expect(app.getByText("Your plan is active.")).toHaveCount(0);
    await app.keyboard.press("Escape");
    await expect(plans).toHaveCount(0);
    await closeSettings(app);
  }, 180_000);

  test("a plugin's link opens it in the marketplace, where it can be reported", async () => {
    await openIosLink("readaware://plugins/night-owl");
    const settings = phoneSettings(app);
    await expect(settings.getByText("Night Owl", { exact: true })).toBeVisible();
    await settings.getByRole("button", { name: "Report Night Owl" }).click();
    const report = app.getByRole("dialog", { name: "Report Night Owl" });
    await report.getByRole("textbox", { name: "What happened" }).fill("It keeps the screen on.");
    await report.getByRole("button", { name: "Send report" }).click();
    await expect(app.getByText("Thanks. Your report was sent.")).toBeVisible();
    await expect(report).toHaveCount(0);

    // A withdrawn plugin is not offered, not even through its own link.
    await openIosLink("readaware://plugins/taken-down");
    await expect(settings.getByText("Night Owl", { exact: true })).toHaveCount(0);
    await expect(settings.getByText("Taken Down", { exact: true })).toHaveCount(0);
    await closeSettings(app);
  });
});
