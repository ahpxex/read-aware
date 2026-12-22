/**
 * The Google and GitHub providers themselves, from `/start` to a signed-in
 * account. Only the providers' HTTP is stood in for: what the relay asks each
 * of them, which answers it accepts as proof of an email, and what a refused
 * sign-in leaves behind all run the production code (`src/oauth.ts`) behind
 * the relay's own routes.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { githubProvider, googleProvider } from "../src/oauth";
import { get, makeRelay, post } from "./harness";

const RELAY = "https://relay.readaware.app";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO = "https://openidconnect.googleapis.com/v1/userinfo";
const GITHUB_TOKEN = "https://github.com/login/oauth/access_token";
const GITHUB_EMAILS = "https://api.github.com/user/emails";

type Sent = { url: string; method: string; headers: Headers; body: string };
type Answer = { status?: number; json: unknown };

/** What each provider endpoint answers in this test, and what it was asked. */
let answers: Record<string, Answer>;
let sent: Sent[];
let network: { mockRestore(): void };
let logged: { mockRestore(): void; mock: { calls: unknown[][] } };

beforeEach(() => {
  answers = {};
  sent = [];
  network = spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input as string, init);
    sent.push({
      url: request.url,
      method: request.method,
      headers: request.headers,
      body: await request.text(),
    });
    const answer = answers[request.url];
    if (!answer) throw new Error(`the relay asked ${request.url}, which this test does not answer`);
    return Response.json(answer.json, { status: answer.status ?? 200 });
  }) as typeof fetch);
  // A refused exchange is logged for the operator; the test reads it here.
  logged = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  network.mockRestore();
  logged.mockRestore();
});

const relay = () =>
  makeRelay(
    { relayOrigin: RELAY },
    {
      google: googleProvider("google-client", "google-secret"),
      github: githubProvider("github-client", "github-secret"),
    },
  );

type Handle = ReturnType<typeof relay>["handle"];

async function authorizeUrl(handle: Handle, provider: string): Promise<URL> {
  const start = await handle(get(`/v1/auth/oauth/${provider}/start`));
  expect(start.status).toBe(302);
  return new URL(start.headers.get("location")!);
}

const callback = (handle: Handle, provider: string, state: string, code = "the-code") =>
  handle(get(`/v1/auth/oauth/${provider}/callback?${new URLSearchParams({ code, state })}`));

/** The whole dance with `provider`; the callback's answer. */
async function finish(handle: Handle, provider: string): Promise<Response> {
  return callback(handle, provider, (await authorizeUrl(handle, provider)).searchParams.get("state")!);
}

/** The email of the account a finished sign-in opens. */
async function signedInEmail(handle: Handle, finished: Response): Promise<string> {
  expect(finished.status).toBe(200);
  const token = (await finished.text()).match(/<code>([^<]+)<\/code>/)![1];
  const verified = await handle(post("/v1/auth/verify", { token }));
  expect(verified.status).toBe(200);
  return ((await verified.json()) as { email: string }).email;
}

/** A refused exchange: 502, no sign-in token, and none of the provider's words. */
async function expectRefused(finished: Response, reason: RegExp) {
  expect(finished.status).toBe(502);
  expect(await finished.json()).toEqual({ error: "oauth exchange failed", code: "relay/upstream-failed" });
  expect(logged.mock.calls).toHaveLength(1);
  expect(String(logged.mock.calls[0]![1])).toMatch(reason);
}

describe("google", () => {
  const signsInAs = (userinfo: unknown) => {
    answers[GOOGLE_TOKEN] = { json: { access_token: "google-access" } };
    answers[GOOGLE_USERINFO] = { json: userinfo };
  };

  test("sends the reader to Google's consent page for this relay's callback", async () => {
    const url = await authorizeUrl(relay().handle, "google");
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    const { state, ...params } = Object.fromEntries(url.searchParams);
    expect(params).toEqual({
      client_id: "google-client",
      redirect_uri: `${RELAY}/v1/auth/oauth/google/callback`,
      response_type: "code",
      scope: "openid email",
      prompt: "select_account",
    });
    expect(state!.length).toBeGreaterThanOrEqual(32);
    // The secret is the relay's, never the browser's.
    expect(url.href).not.toContain("google-secret");
    expect(sent).toEqual([]);
  });

  test("trades the code for the account's verified email", async () => {
    signsInAs({ email: "Reader@Example.com", email_verified: true });
    const { handle } = relay();
    expect(await signedInEmail(handle, await finish(handle, "google"))).toBe("reader@example.com");

    const [exchange, userinfo] = sent;
    expect(sent.map(({ url, method }) => [method, url])).toEqual([
      ["POST", GOOGLE_TOKEN],
      ["GET", GOOGLE_USERINFO],
    ]);
    expect(exchange!.headers.get("content-type")).toBe("application/x-www-form-urlencoded");
    expect(Object.fromEntries(new URLSearchParams(exchange!.body))).toEqual({
      code: "the-code",
      client_id: "google-client",
      client_secret: "google-secret",
      // Google refuses a redirect_uri other than the one the code was minted for.
      redirect_uri: `${RELAY}/v1/auth/oauth/google/callback`,
      grant_type: "authorization_code",
    });
    expect(userinfo!.headers.get("authorization")).toBe("Bearer google-access");
  });

  test.each([
    ["an email Google has not verified", { email: "victim@example.com", email_verified: false }],
    ["an email whose verification Google does not state", { email: "victim@example.com" }],
    ["a truthy word instead of a verification", { email: "victim@example.com", email_verified: "false" }],
    ["no email", { email_verified: true }],
    ["an empty email", { email: "", email_verified: true }],
  ])("refuses %s", async (_case, userinfo) => {
    signsInAs(userinfo);
    await expectRefused(await finish(relay().handle, "google"), /google account has no verified email/);
  });

  test("a code Google refuses never reaches the account lookup", async () => {
    answers[GOOGLE_TOKEN] = { status: 400, json: { error: "invalid_grant" } };
    await expectRefused(await finish(relay().handle, "google"), /google token exchange failed: 400/);
    expect(sent.map((request) => request.url)).toEqual([GOOGLE_TOKEN]);
  });

  test("an exchange without an access token is a refusal", async () => {
    answers[GOOGLE_TOKEN] = { json: { id_token: "unused" } };
    await expectRefused(await finish(relay().handle, "google"), /google token exchange returned no access token/);
    expect(sent.map((request) => request.url)).toEqual([GOOGLE_TOKEN]);
  });

  test("a failed userinfo lookup proves nothing, whatever its body says", async () => {
    signsInAs({ email: "victim@example.com", email_verified: true });
    answers[GOOGLE_USERINFO]!.status = 401;
    await expectRefused(await finish(relay().handle, "google"), /google userinfo failed: 401/);
  });
});

describe("github", () => {
  const holds = (emails: unknown) => {
    answers[GITHUB_TOKEN] = { json: { access_token: "github-access" } };
    answers[GITHUB_EMAILS] = { json: emails };
  };

  test("sends the reader to GitHub's consent page for this relay's callback", async () => {
    const url = await authorizeUrl(relay().handle, "github");
    expect(url.origin + url.pathname).toBe("https://github.com/login/oauth/authorize");
    const { state, ...params } = Object.fromEntries(url.searchParams);
    expect(params).toEqual({
      client_id: "github-client",
      redirect_uri: `${RELAY}/v1/auth/oauth/github/callback`,
      scope: "user:email",
    });
    expect(state!.length).toBeGreaterThanOrEqual(32);
    expect(url.href).not.toContain("github-secret");
  });

  test("trades the code for the primary email, asking the way GitHub requires", async () => {
    holds([
      { email: "old@example.com", primary: false, verified: true },
      { email: "reader@example.com", primary: true, verified: true },
    ]);
    const { handle } = relay();
    expect(await signedInEmail(handle, await finish(handle, "github"))).toBe("reader@example.com");

    const [exchange, emails] = sent;
    expect(sent.map(({ url, method }) => [method, url])).toEqual([
      ["POST", GITHUB_TOKEN],
      ["GET", GITHUB_EMAILS],
    ]);
    // Without this GitHub answers form-encoded, not JSON.
    expect(exchange!.headers.get("accept")).toBe("application/json");
    expect(Object.fromEntries(new URLSearchParams(exchange!.body))).toEqual({
      code: "the-code",
      client_id: "github-client",
      client_secret: "github-secret",
      redirect_uri: `${RELAY}/v1/auth/oauth/github/callback`,
    });
    expect(emails!.headers.get("authorization")).toBe("Bearer github-access");
    // GitHub's API refuses requests without one.
    expect(emails!.headers.get("user-agent")).toBeTruthy();
  });

  test("an unverified primary email is passed over for a verified one", async () => {
    holds([
      { email: "victim@example.com", primary: true, verified: false },
      { email: "reader@example.com", primary: false, verified: true },
    ]);
    const { handle } = relay();
    expect(await signedInEmail(handle, await finish(handle, "github"))).toBe("reader@example.com");
  });

  test.each([
    ["only unverified emails", [{ email: "victim@example.com", primary: true, verified: false }]],
    ["no emails", []],
  ])("refuses an account with %s", async (_case, emails) => {
    holds(emails);
    await expectRefused(await finish(relay().handle, "github"), /github account has no verified email/);
  });

  test("a refused code, which GitHub reports in a 200, signs nobody in", async () => {
    answers[GITHUB_TOKEN] = { json: { error: "bad_verification_code" } };
    await expectRefused(await finish(relay().handle, "github"), /github token exchange returned no access token/);
    expect(sent.map((request) => request.url)).toEqual([GITHUB_TOKEN]);
  });

  test("an exchange GitHub fails is a refusal, whatever its body says", async () => {
    holds([{ email: "victim@example.com", primary: true, verified: true }]);
    answers[GITHUB_TOKEN]!.status = 503;
    await expectRefused(await finish(relay().handle, "github"), /github token exchange failed: 503/);
    expect(sent.map((request) => request.url)).toEqual([GITHUB_TOKEN]);
  });

  test("a failed emails lookup proves nothing, whatever its body says", async () => {
    holds([{ email: "victim@example.com", primary: true, verified: true }]);
    answers[GITHUB_EMAILS]!.status = 403;
    await expectRefused(await finish(relay().handle, "github"), /github emails lookup failed: 403/);
  });
});

describe("the state", () => {
  beforeEach(() => {
    answers[GOOGLE_TOKEN] = { json: { access_token: "google-access" } };
    answers[GOOGLE_USERINFO] = { json: { email: "reader@example.com", email_verified: true } };
  });

  test("a callback without a state the relay minted asks the provider nothing", async () => {
    const { handle } = relay();
    await authorizeUrl(handle, "google");
    expect((await callback(handle, "google", "forged-state")).status).toBe(401);
    expect((await handle(get("/v1/auth/oauth/google/callback?code=the-code"))).status).toBe(400);
    expect(sent).toEqual([]);
  });

  test("a state minted for one provider does not finish at the other, and is spent by the try", async () => {
    const { handle } = relay();
    const state = (await authorizeUrl(handle, "google")).searchParams.get("state")!;
    expect((await callback(handle, "github", state)).status).toBe(401);
    expect((await callback(handle, "google", state)).status).toBe(401);
    expect(sent).toEqual([]);
  });

  test("a failed exchange spends its state: the same link cannot be tried again", async () => {
    const { handle } = relay();
    answers[GOOGLE_USERINFO]!.json = { email: "reader@example.com", email_verified: false };
    const state = (await authorizeUrl(handle, "google")).searchParams.get("state")!;
    expect((await callback(handle, "google", state)).status).toBe(502);
    answers[GOOGLE_USERINFO]!.json = { email: "reader@example.com", email_verified: true };
    expect((await callback(handle, "google", state)).status).toBe(401);
  });

  test("every start mints its own state", async () => {
    const { handle } = relay();
    const states = await Promise.all(
      [1, 2, 3].map(async () => (await authorizeUrl(handle, "google")).searchParams.get("state")),
    );
    expect(new Set(states).size).toBe(3);
  });
});
