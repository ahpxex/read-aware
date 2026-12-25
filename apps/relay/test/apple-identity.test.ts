/**
 * Sign in with Apple: the system sheet's token, the web flow's form POST, and
 * the grant withdrawn with the account. appleid.apple.com is stood in for; the
 * tokens carry real RSA signatures and the client secret is a real ES256 JWT.
 */
import { describe, expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign, verify, createPublicKey } from "node:crypto";
import { createAppleIdentity } from "../src/apple-identity";
import type { OAuthProvider } from "../src/ports";
import { del, get, login, makeRelay, post } from "./harness";

const BUNDLE = "com.readaware.app";
const SERVICES = "com.readaware.app.web";
const NONCE = "raw-nonce";
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

function relayWithApple(options: { email?: string; failRevoke?: boolean } = {}) {
  const calls: { path: string; form: URLSearchParams }[] = [];
  let clock = () => 0;
  const idToken = (claims: object = {}) => {
    const input = `${encode({ alg: "RS256", kid: "k1" })}.${encode({
      iss: "https://appleid.apple.com",
      aud: BUNDLE,
      exp: Math.floor(clock() / 1000) + 600,
      nonce: createHash("sha256").update(NONCE).digest("hex"),
      email: options.email ?? "Hidden@privaterelay.appleid.com",
      email_verified: "true",
      ...claims,
    })}`;
    return `${input}.${sign("sha256", Buffer.from(input), rsa.privateKey).toString("base64url")}`;
  };
  const oauthProviders: Record<string, OAuthProvider> = {};
  const relay = makeRelay({}, oauthProviders, {}, null, null, {
    appleFrom: (grants, now) => {
      clock = now;
      const apple = createAppleIdentity({
        teamId: "TEAM",
        bundleId: BUNDLE,
        servicesId: SERVICES,
        keyId: "KEY",
        privateKey: ec.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
        grants,
        now,
        fetch: (async (input: string, init?: RequestInit) => {
          const path = new URL(input).pathname;
          if (path === "/auth/keys") {
            return Response.json({ keys: [{ ...rsa.publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256" }] });
          }
          const form = new URLSearchParams(init?.body as string);
          calls.push({ path, form });
          if (path === "/auth/revoke") return new Response(null, { status: options.failRevoke ? 503 : 200 });
          if (form.get("code") === "used") return Response.json({ error: "invalid_grant" }, { status: 400 });
          const clientId = form.get("client_id")!;
          return Response.json({ id_token: idToken({ aud: clientId }), refresh_token: `refresh-${clientId}` });
        }) as typeof fetch,
      });
      oauthProviders.apple = apple.web!;
      return apple;
    },
  });
  const signIn = (body: object = {}) =>
    relay.handle(
      post("/v1/auth/apple", { identityToken: idToken(), authorizationCode: "code", nonce: NONCE, ...body }),
    );
  return { ...relay, calls, idToken, signIn };
}

const HIDDEN = "hidden@privaterelay.appleid.com";

describe("the system sheet", () => {
  test("a verified token signs in like any other door", async () => {
    const r = relayWithApple();
    const res = await r.signIn();
    expect(res.status).toBe(200);
    const { token } = (await res.json()) as { token: string };
    const verified = await r.handle(post("/v1/auth/verify", { token }));
    expect(await verified.json()).toMatchObject({ email: HIDDEN, keys: null });
    expect(await r.appleGrants.list(HIDDEN)).toEqual([{ clientId: BUNDLE, refreshToken: `refresh-${BUNDLE}` }]);
  });

  test("the client secret is a JWT Apple's side can verify", async () => {
    const r = relayWithApple();
    await r.signIn();
    const [header, claims, signature] = r.calls[0]!.form.get("client_secret")!.split(".") as [string, string, string];
    expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({ alg: "ES256", kid: "KEY" });
    expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toMatchObject({ iss: "TEAM", sub: BUNDLE });
    const key = { key: createPublicKey(ec.privateKey), dsaEncoding: "ieee-p1363" as const };
    expect(verify("sha256", Buffer.from(`${header}.${claims}`), key, Buffer.from(signature, "base64url"))).toBe(true);
  });

  test("a token for another app, request, time or email state is refused", async () => {
    const r = relayWithApple();
    const refused = [
      { identityToken: r.idToken({ aud: "com.example.other" }) },
      { identityToken: r.idToken({ iss: "https://evil.example" }) },
      { identityToken: r.idToken({ exp: 1 }) },
      { identityToken: r.idToken({ email_verified: false }) },
      { identityToken: r.idToken().replace(/\.[^.]+$/, ".AAAA") },
      { identityToken: "nonsense" },
      { nonce: "another" },
      { authorizationCode: "used" },
    ];
    for (const body of refused) expect((await r.signIn(body)).status).toBe(401);
    expect((await r.signIn({ nonce: "" })).status).toBe(400);
    expect(await r.appleGrants.list(HIDDEN)).toEqual([]);
  });

  test("answers 501 until it is configured", async () => {
    const { handle } = makeRelay();
    const res = await handle(post("/v1/auth/apple", { identityToken: "a", authorizationCode: "b", nonce: "c" }));
    expect(res.status).toBe(501);
  });
});

test("the web flow comes back as a form POST and opens the same account", async () => {
  const r = relayWithApple();
  const start = await r.handle(get("/v1/auth/oauth/apple/start"));
  const authorize = new URL(start.headers.get("location")!);
  expect(authorize.searchParams.get("client_id")).toBe(SERVICES);
  expect(authorize.searchParams.get("response_mode")).toBe("form_post");
  const state = authorize.searchParams.get("state")!;
  expect((await r.handle(get(`/v1/auth/oauth/apple/callback?code=code&state=${state}`))).status).toBe(405);
  const callback = await r.handle(
    new Request("https://relay.test/v1/auth/oauth/apple/callback", {
      method: "POST",
      body: new URLSearchParams({ code: "code", state }),
    }),
  );
  const token = (await callback.text()).match(/<code>([^<]+)<\/code>/)![1];
  const verified = await r.handle(post("/v1/auth/verify", { token }));
  expect(await verified.json()).toMatchObject({ email: HIDDEN });
});

describe("deleting the account", () => {
  test("withdraws every grant it gave", async () => {
    const r = relayWithApple({ email: "reader@example.com" });
    await r.signIn();
    await r.appleGrants.put("reader@example.com", SERVICES, "refresh-web");
    const { session } = await login(r.handle, "reader@example.com");
    expect((await r.handle(del("/v1/account", session))).status).toBe(204);
    const revoked = r.calls.filter((call) => call.path === "/auth/revoke");
    expect(new Map(revoked.map(({ form }) => [form.get("client_id"), form.get("token")]))).toEqual(
      new Map([
        [BUNDLE, `refresh-${BUNDLE}`],
        [SERVICES, "refresh-web"],
      ]),
    );
    expect(await r.appleGrants.list("reader@example.com")).toEqual([]);
  });

  test("stops before anything is wiped when Apple cannot be reached", async () => {
    const r = relayWithApple({ email: "reader@example.com", failRevoke: true });
    await r.signIn();
    const { session } = await login(r.handle, "reader@example.com");
    expect((await r.handle(del("/v1/account", session))).status).toBe(502);
    expect((await r.handle(get("/v1/account", session))).status).toBe(200);
  });
});
