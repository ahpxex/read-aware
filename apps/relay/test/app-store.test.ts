/**
 * App Store subscriptions: who gets a plan for which signed transaction. The
 * signatures are real (a test chain in place of Apple's), so the verification
 * path runs as it does in production.
 */
import { describe, expect, test } from "bun:test";
import { APP_STORE_PRODUCTS, type AccountResponse, type BillingPlanId } from "@read-aware/core";
import type { AiModel } from "../src/ai-proxy";
import { appStoreSigner, signedByAppStore, TEST_ROOT_SHA256, unmarkedSigner } from "./fixtures/app-store-signer";
import { del, get, login, makeRelay, post } from "./harness";

const DAY = 24 * 60 * 60 * 1000;
const MONTH = 30 * DAY;
const START = 1_755_000_000_000;
const BUNDLE = "com.readaware.app";

function relay(config: Parameters<typeof makeRelay>[0] = {}) {
  return makeRelay(config, {}, {}, null, null, {
    appStore: { bundleId: BUNDLE, rootCertificateSha256: TEST_ROOT_SHA256 },
  });
}
type Relay = ReturnType<typeof relay>;

const transaction = (plan: BillingPlanId, accountId: string | null, more: object = {}) => ({
  bundleId: BUNDLE,
  productId: APP_STORE_PRODUCTS[plan],
  environment: "Production",
  transactionId: "2000000000000001",
  originalTransactionId: "2000000000000001",
  purchaseDate: START,
  expiresDate: START + MONTH,
  signedDate: START + 1_000,
  ...(accountId ? { appAccountToken: accountId.toUpperCase() } : {}),
  ...more,
});

const claim = async (r: Relay, session: string, payload: object, signer = appStoreSigner) =>
  r.handle(post("/v1/billing/app-store", { signedTransaction: await signedByAppStore(payload, signer) }, session));

const notify = async (r: Relay, type: string, tx: object, renewal?: object) =>
  r.handle(
    post("/v1/billing/app-store/notifications", {
      signedPayload: await signedByAppStore({
        notificationType: type,
        signedDate: START + 1_000,
        data: {
          bundleId: BUNDLE,
          signedTransactionInfo: await signedByAppStore(tx),
          ...(renewal ? { signedRenewalInfo: await signedByAppStore({ signedDate: START + 1_000, ...renewal }) } : {}),
        },
      }),
    }),
  );

const accountOf = async (r: Relay, session: string) =>
  (await (await r.handle(get("/v1/account", session))).json()) as AccountResponse;

describe("a device claims its purchase", () => {
  test("the bought plan is in force until its period ends, then the account is free again", async () => {
    const r = relay();
    const { session, accountId } = await login(r.handle, "reader@example.com");
    const claimed = await claim(r, session, transaction("pro", accountId));
    expect(claimed.status).toBe(200);
    expect(await claimed.json()).toEqual({ tier: "pro", tierExpiresAtMs: START + MONTH });
    expect(await accountOf(r, session)).toMatchObject({
      tier: "pro",
      planSource: "app-store",
      hasBilling: false,
      limits: { aiMonthlyCredits: 5_000 },
    });
    r.advance(MONTH + 1);
    expect(await accountOf(r, session)).toMatchObject({ tier: "free", planSource: null });
  });

  test("another account on the same phone cannot take the subscription, claimed or not", async () => {
    const r = relay();
    const owner = await login(r.handle, "owner@example.com");
    const other = await login(r.handle, "other@example.com");
    const tx = transaction("sync", owner.accountId);
    const early = await claim(r, other.session, tx);
    expect(early.status).toBe(409);
    expect(await early.json()).toMatchObject({ code: "relay/subscription-claimed" });
    expect((await claim(r, owner.session, tx)).status).toBe(200);
    expect((await claim(r, other.session, transaction("sync", null))).status).toBe(409);
    expect((await accountOf(r, other.session)).tier).toBe("free");
  });

  test("a subscription outlives its deleted account and can be claimed by the next one", async () => {
    const r = relay();
    const first = await login(r.handle, "reader@example.com");
    const tx = transaction("sync", first.accountId);
    await claim(r, first.session, tx);
    expect((await r.handle(del("/v1/account", first.session))).status).toBe(204);
    const second = await login(r.handle, "reader@example.com");
    expect((await claim(r, second.session, tx)).status).toBe(200);
    expect((await accountOf(r, second.session)).tier).toBe("sync");
  });

  test("deleting the account forgets neither a refund nor the month's built-in AI", async () => {
    const upstream = (async () =>
      Response.json({ usage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000 } })) as unknown as typeof fetch;
    const model: AiModel = {
      id: "m",
      name: "M",
      upstreamBaseUrl: "https://ai.test",
      upstreamModel: "m",
      apiKey: "k",
      inputMicroUsdPerMTok: 1_000_000,
      cacheHitMicroUsdPerMTok: 1_000_000,
      outputMicroUsdPerMTok: 1_000_000,
    };
    const r = makeRelay({}, {}, { models: [model], fetch: upstream }, null, null, {
      appStore: { bundleId: BUNDLE, rootCertificateSha256: TEST_ROOT_SHA256 },
    });
    const first = await login(r.handle, "reader@example.com");
    const tx = transaction("pro", first.accountId);
    await claim(r, first.session, tx);
    const ask = { model: "m", messages: [{ role: "user", content: "hi" }] };
    expect((await r.handle(post("/v1/ai/chat/completions", ask, first.session))).status).toBe(200);
    await r.settleBackground();
    const spent = (await accountOf(r, first.session)).aiCreditsUsed;
    expect(spent).toBeGreaterThan(0);
    await r.handle(del("/v1/account", first.session));

    const second = await login(r.handle, "reader@example.com");
    expect((await accountOf(r, second.session)).aiCreditsUsed).toBe(0);
    await claim(r, second.session, tx);
    expect(await accountOf(r, second.session)).toMatchObject({ tier: "pro", aiCreditsUsed: spent });
    await r.handle(del("/v1/account", second.session));

    // Refunded while nobody holds it: the copy from before must not bring it back.
    await notify(r, "REFUND", { ...tx, revocationDate: START, signedDate: START + DAY });
    const third = await login(r.handle, "reader@example.com");
    await claim(r, third.session, tx);
    expect((await accountOf(r, third.session)).tier).toBe("free");
  });

  test("a sandbox purchase opens the plan with only a taste of its built-in AI", async () => {
    const r = relay();
    const { session, accountId } = await login(r.handle, "tester@example.com");
    await claim(r, session, transaction("max", accountId, { environment: "Sandbox" }));
    const account = await accountOf(r, session);
    expect(account.tier).toBe("max");
    expect(account.limits.aiMonthlyCredits).toBe(200);
  });

  test("only the App Store's own signature counts, for this app and its plans", async () => {
    const r = relay();
    const { session, accountId } = await login(r.handle, "reader@example.com");
    const good = transaction("max", accountId);
    expect((await claim(r, session, good, unmarkedSigner)).status).toBe(400);
    // Real Apple root expected, test chain presented.
    const strict = makeRelay();
    const stranger = await login(strict.handle, "reader@example.com");
    expect((await claim(strict as Relay, stranger.session, good)).status).toBe(400);
    const [header, , signature] = (await signedByAppStore(good)).split(".");
    const forged = Buffer.from(JSON.stringify({ ...good, expiresDate: START + 100 * MONTH })).toString("base64url");
    for (const signedTransaction of [`${header}.${forged}.${signature}`, "a.b.c", "nonsense"]) {
      expect((await r.handle(post("/v1/billing/app-store", { signedTransaction }, session))).status).toBe(400);
    }
    expect((await claim(r, session, { ...good, bundleId: "com.example.other" })).status).toBe(400);
    expect((await claim(r, session, { ...good, productId: "com.readaware.app.unknown" })).status).toBe(400);
    expect((await claim(r, session, { ...good, isUpgraded: true })).status).toBe(400);
    expect((await accountOf(r, session)).tier).toBe("free");
  });
});

describe("the App Store notifies", () => {
  test("a renewal extends the plan, and a late copy of the old period does not take it back", async () => {
    const r = relay();
    const { session, accountId } = await login(r.handle, "reader@example.com");
    const first = transaction("sync", accountId);
    await claim(r, session, first);
    const renewed = {
      ...first,
      transactionId: "2",
      purchaseDate: START + MONTH,
      expiresDate: START + 2 * MONTH,
      signedDate: START + MONTH,
    };
    expect((await notify(r, "DID_RENEW", renewed)).status).toBe(200);
    await claim(r, session, { ...first, signedDate: START + MONTH + DAY });
    r.advance(MONTH + DAY);
    expect(await accountOf(r, session)).toMatchObject({ tier: "sync", tierExpiresAtMs: START + 2 * MONTH });
  });

  test("a purchase nobody claimed yet reaches the account it names", async () => {
    const r = relay();
    const { session, accountId } = await login(r.handle, "reader@example.com");
    await notify(r, "SUBSCRIBED", transaction("pro", accountId));
    expect((await accountOf(r, session)).tier).toBe("pro");
  });

  test("a refund ends the plan at once, and the copy from before it cannot bring it back", async () => {
    const r = relay();
    const { session, accountId } = await login(r.handle, "reader@example.com");
    const tx = transaction("pro", accountId);
    await claim(r, session, tx);
    await notify(r, "REFUND", { ...tx, revocationDate: START, signedDate: START + DAY });
    expect((await accountOf(r, session)).tier).toBe("free");
    await claim(r, session, tx);
    expect((await accountOf(r, session)).tier).toBe("free");
  });

  test("a failed payment keeps the plan through its grace period, whatever the device hands in", async () => {
    const r = relay();
    const { session, accountId } = await login(r.handle, "reader@example.com");
    const tx = transaction("sync", accountId);
    await claim(r, session, tx);
    r.advance(MONTH - DAY);
    await notify(
      r,
      "DID_FAIL_TO_RENEW",
      { ...tx, signedDate: START + MONTH - DAY },
      {
        gracePeriodExpiresDate: START + MONTH + 16 * DAY,
      },
    );
    await claim(r, session, { ...tx, signedDate: START + MONTH });
    r.advance(10 * DAY);
    expect((await accountOf(r, session)).tier).toBe("sync");
    r.advance(10 * DAY);
    expect((await accountOf(r, session)).tier).toBe("free");
  });

  test("an unsigned or foreign notification changes nothing", async () => {
    const r = relay();
    const { session, accountId } = await login(r.handle, "reader@example.com");
    const tx = transaction("max", accountId);
    const unsigned = post("/v1/billing/app-store/notifications", { signedPayload: "x.y.z" });
    expect((await r.handle(unsigned)).status).toBe(400);
    expect((await r.handle(post("/v1/billing/app-store/notifications", { hello: 1 }))).status).toBe(400);
    expect((await notify(r, "SUBSCRIBED", { ...tx, bundleId: "com.example.other" })).status).toBe(200);
    // For an account that no longer exists.
    expect((await notify(r, "SUBSCRIBED", transaction("max", crypto.randomUUID()))).status).toBe(200);
    expect((await accountOf(r, session)).tier).toBe("free");
  });
});

describe("beside the other ways to a plan", () => {
  const ADMIN = "admin-secret";
  const grant = (r: Relay, tier: string) =>
    r.handle(post("/v1/admin/tier", { email: "reader@example.com", tier }, ADMIN));

  test("the better plan is in force, and one side ending leaves the other", async () => {
    const r = relay({ adminToken: ADMIN });
    const { session, accountId } = await login(r.handle, "reader@example.com");
    await grant(r, "sync");
    await claim(r, session, transaction("pro", accountId));
    expect(await accountOf(r, session)).toMatchObject({ tier: "pro", planSource: "app-store" });
    await grant(r, "max");
    expect(await accountOf(r, session)).toMatchObject({ tier: "max", planSource: "granted" });
    await grant(r, "free");
    expect(await accountOf(r, session)).toMatchObject({ tier: "pro", planSource: "app-store" });
  });

  test("Stripe checkout is refused while the App Store bills the account", async () => {
    const r = makeRelay({}, {}, {}, { secretKey: "sk", webhookSecret: "wh" }, null, {
      appStore: { bundleId: BUNDLE, rootCertificateSha256: TEST_ROOT_SHA256 },
    });
    const { session, accountId } = await login(r.handle, "reader@example.com");
    await claim(r, session, transaction("sync", accountId));
    expect((await r.handle(post("/v1/billing/checkout", { plan: "pro" }, session))).status).toBe(409);
  });
});
