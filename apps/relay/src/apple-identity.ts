/**
 * Sign in with Apple, both ways: the system sheet on iPhone and iPad hands the
 * app an identity token and a code (POST /v1/auth/apple); everywhere else the
 * ordinary web flow runs (/v1/auth/oauth/apple/*), because a reader who hid
 * their email from us on the phone can reach the same account on a computer
 * only through Apple. Both end in a verified email, like every other door.
 *
 * What Apple adds is a duty: deleting the account must revoke the grant, so
 * the refresh token each sign-in yields is kept until then and used for
 * nothing else.
 */
import type { AppleSignInBody } from "@read-aware/core";
import type { AppleGrantStore, AppleIdentity, OAuthProvider } from "./ports";
import type { D1Like } from "./account-store";

const APPLE = "https://appleid.apple.com";

/** The token or code itself is bad: the reader starts over. */
export class AppleSignInRejected extends Error {
  constructor(message: string) {
    super(`apple sign-in: ${message}`);
    this.name = "AppleSignInRejected";
  }
}

export type AppleIdentityConfig = {
  teamId: string;
  /** The app's bundle id: the audience of system-sheet tokens. */
  bundleId: string;
  /** The website's Services ID; without one there is no web flow. */
  servicesId?: string;
  keyId: string;
  /** The Sign in with Apple key, PKCS#8 PEM (the .p8 file's text). */
  privateKey: string;
  grants: AppleGrantStore;
  now(): number;
  /** Injectable so tests stand in for appleid.apple.com. */
  fetch?: typeof fetch;
};

type Claims = { email?: unknown; email_verified?: unknown; nonce?: unknown };
type VerifyKey = JsonWebKey & { kid?: string };

const encoder = new TextEncoder();

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "");
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));
}

const jsonPart = (text: string): Record<string, unknown> =>
  JSON.parse(new TextDecoder().decode(fromBase64(text))) as Record<string, unknown>;

async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function createAppleIdentity(config: AppleIdentityConfig): AppleIdentity & { web: OAuthProvider | null } {
  const request = config.fetch ?? fetch;
  let keys: VerifyKey[] = [];

  /** Apple's token key `kid`; asked for again when it is one we have not seen (Apple rotates them). */
  async function verifyKey(kid: string): Promise<VerifyKey> {
    const known = keys.find((key) => key.kid === kid);
    if (known) return known;
    const res = await request(`${APPLE}/auth/keys`);
    if (!res.ok) throw new Error(`apple token keys unavailable: ${res.status}`);
    keys = ((await res.json()) as { keys: VerifyKey[] }).keys;
    const key = keys.find((candidate) => candidate.kid === kid);
    if (!key) throw new AppleSignInRejected("signed with an unknown key");
    return key;
  }

  async function verifiedClaims(identityToken: string, audience: string): Promise<Claims> {
    const parts = identityToken.split(".");
    if (parts.length !== 3) throw new AppleSignInRejected("malformed identity token");
    const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string];
    let header: Record<string, unknown>;
    let claims: Record<string, unknown>;
    let signature: Uint8Array<ArrayBuffer>;
    try {
      header = jsonPart(encodedHeader);
      claims = jsonPart(encodedPayload);
      signature = fromBase64(encodedSignature);
    } catch {
      // Undecodable: the caller's bytes, reported as the rejection it is.
      throw new AppleSignInRejected("malformed identity token");
    }
    if (header.alg !== "RS256" || typeof header.kid !== "string") {
      throw new AppleSignInRejected("unexpected token signature");
    }
    const key = await crypto.subtle.importKey(
      "jwk",
      await verifyKey(header.kid),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const signed = encoder.encode(`${encodedHeader}.${encodedPayload}`);
    if (!(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, signed))) {
      throw new AppleSignInRejected("wrong token signature");
    }
    if (claims.iss !== APPLE || claims.aud !== audience) throw new AppleSignInRejected("token for another app");
    if (typeof claims.exp !== "number" || claims.exp * 1000 <= config.now()) {
      throw new AppleSignInRejected("expired identity token");
    }
    return claims;
  }

  function verifiedEmail(claims: Claims): string {
    // Apple sends the flag as a boolean or as a string.
    const verified = claims.email_verified === true || claims.email_verified === "true";
    if (typeof claims.email !== "string" || !claims.email || !verified) {
      throw new AppleSignInRejected("the Apple account has no verified email");
    }
    return claims.email.trim().toLowerCase();
  }

  /** The short-lived JWT Apple takes as this client's secret. */
  async function clientSecret(clientId: string): Promise<string> {
    const der = fromBase64(config.privateKey.replace(/-----[^-]+-----/g, "").replace(/\s+/g, ""));
    const key = await crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    const issuedAt = Math.floor(config.now() / 1000);
    const part = (value: unknown) => base64Url(encoder.encode(JSON.stringify(value)));
    const input = `${part({ alg: "ES256", kid: config.keyId })}.${part({
      iss: config.teamId,
      iat: issuedAt,
      exp: issuedAt + 300,
      aud: APPLE,
      sub: clientId,
    })}`;
    const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, encoder.encode(input));
    return `${input}.${base64Url(new Uint8Array(signature))}`;
  }

  async function callApple(path: "token" | "revoke", clientId: string, form: Record<string, string>) {
    return request(`${APPLE}/auth/${path}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: await clientSecret(clientId),
        ...form,
      }).toString(),
    });
  }

  async function exchange(
    clientId: string,
    code: string,
    redirectUri?: string,
  ): Promise<{ identityToken: string; refreshToken: string }> {
    const res = await callApple("token", clientId, {
      grant_type: "authorization_code",
      code,
      ...(redirectUri ? { redirect_uri: redirectUri } : {}),
    });
    const body = (await res.json()) as { error?: string; id_token?: string; refresh_token?: string };
    if (body.error === "invalid_grant") throw new AppleSignInRejected("used or expired authorization code");
    if (!res.ok || !body.id_token || !body.refresh_token) {
      throw new Error(`apple token exchange failed: ${res.status} ${body.error ?? ""}`);
    }
    return { identityToken: body.id_token, refreshToken: body.refresh_token };
  }

  const { servicesId } = config;
  return {
    async signIn({ identityToken, authorizationCode, nonce }: AppleSignInBody) {
      const claims = await verifiedClaims(identityToken, config.bundleId);
      // The nonce ties the token to the request this app made: one lifted
      // from somewhere else is useless without the value behind the hash.
      if (claims.nonce !== (await sha256Hex(nonce))) throw new AppleSignInRejected("token for another request");
      const email = verifiedEmail(claims);
      const { refreshToken } = await exchange(config.bundleId, authorizationCode);
      await config.grants.put(email, config.bundleId, refreshToken);
      return email;
    },
    async revoke(email) {
      for (const grant of await config.grants.list(email)) {
        // 200 also answers a grant the reader already withdrew.
        const res = await callApple("revoke", grant.clientId, {
          token: grant.refreshToken,
          token_type_hint: "refresh_token",
        });
        if (!res.ok) throw new Error(`apple grant revocation failed: ${res.status}`);
        await config.grants.delete(email, grant.clientId);
      }
    },
    web: servicesId
      ? {
          // Apple returns the email scope only to a form POST.
          formPostCallback: true,
          authorizeUrl(state, redirectUri) {
            const params = new URLSearchParams({
              client_id: servicesId,
              redirect_uri: redirectUri,
              response_type: "code",
              response_mode: "form_post",
              scope: "email",
              state,
            });
            return `${APPLE}/auth/authorize?${params}`;
          },
          async exchangeCode(code, redirectUri) {
            const { identityToken, refreshToken } = await exchange(servicesId, code, redirectUri);
            const email = verifiedEmail(await verifiedClaims(identityToken, servicesId));
            await config.grants.put(email, servicesId, refreshToken);
            return email;
          },
        }
      : null,
  };
}

export class SqlAppleGrantStore implements AppleGrantStore {
  constructor(
    private db: D1Like,
    private now: () => number = Date.now,
  ) {}

  async put(email: string, clientId: string, refreshToken: string): Promise<void> {
    await this.db
      .prepare(
        `INSERT OR REPLACE INTO apple_grants (email, client_id, refresh_token, updated_at)
         VALUES (?1, ?2, ?3, ?4)`,
      )
      .bind(email, clientId, refreshToken, new Date(this.now()).toISOString())
      .run();
  }

  async list(email: string): Promise<{ clientId: string; refreshToken: string }[]> {
    const { results } = await this.db
      .prepare(`SELECT client_id, refresh_token FROM apple_grants WHERE email = ?1`)
      .bind(email)
      .all<{ client_id: string; refresh_token: string }>();
    return results.map((row) => ({ clientId: row.client_id, refreshToken: row.refresh_token }));
  }

  async delete(email: string, clientId: string): Promise<void> {
    await this.db.prepare(`DELETE FROM apple_grants WHERE email = ?1 AND client_id = ?2`).bind(email, clientId).run();
  }
}
