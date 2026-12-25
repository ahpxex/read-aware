/**
 * Worker entry: bind the Cloudflare environment to the relay's ports and hand
 * every request to the router. Bindings are typed structurally — exactly the
 * subset this code touches — so the whole package typechecks and tests in the
 * bun toolchain without Cloudflare's ambient types.
 */
import { SqlAccountStore, type D1Like } from "./account-store";
import { deepseekModels } from "./ai-proxy";
import { SqlAiUsageStore } from "./ai-usage-store";
import { createAppleIdentity, SqlAppleGrantStore } from "./apple-identity";
import { APPLE_ROOT_CA_G3_SHA256 } from "./app-store";
import { AccountMailbox, stubMailbox } from "./do-mailbox";
import { resendMagicLinkSender, resendOperatorMail } from "./email";
import { cleanupRelayStorage } from "./housekeeping";
import { githubProvider, googleProvider } from "./oauth";
import { SqlRateLimitStore } from "./rate-limit-store";
import { DEFAULT_CONFIG, type BlobStore, type OAuthProvider, type RelayPorts } from "./ports";
import { SqlReportStore } from "./report-store";
import { createRelayHandler } from "./router";

export { AccountMailbox };

type R2Like = {
  put(key: string, value: Uint8Array, options?: { customMetadata?: Record<string, string> }): Promise<unknown>;
  get(key: string): Promise<{
    arrayBuffer(): Promise<ArrayBuffer>;
    size: number;
    customMetadata?: Record<string, string>;
  } | null>;
  head(key: string): Promise<{ size: number; customMetadata?: Record<string, string> } | null>;
  delete(key: string): Promise<void>;
  list(options: {
    prefix: string;
    cursor?: string;
  }): Promise<{ objects: { key: string; size: number; uploaded: Date }[]; truncated: boolean; cursor?: string }>;
};

type Env = {
  DB: D1Like;
  BLOBS: R2Like;
  MAILBOX: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(input: string, init?: RequestInit): Promise<Response> };
  };
  /** Rate Limiting binding (wrangler.jsonc `ratelimits`): per-account budget. */
  ACCOUNT_LIMITER: { limit(options: { key: string }): Promise<{ success: boolean }> };
  /** "1" returns magic tokens in the response — local dev ONLY. */
  MAGIC_LINK_ECHO?: string;
  RESEND_API_KEY?: string;
  MAIL_FROM?: string;
  APP_ORIGIN?: string;
  APP_LINK_SCHEME?: "readaware" | "readaware-dev";
  /** Where `client=web` OAuth finishes land; defaults to the app origin. */
  WEB_APP_ORIGIN?: string;
  /** The relay's own public origin (Stripe success redirects); dev overrides
   * to http://localhost:8787 in .dev.vars. */
  RELAY_ORIGIN?: string;
  /** Free-tier quota overrides (integers); defaults in DEFAULT_CONFIG. */
  MAX_ACCOUNT_BLOB_BYTES?: string;
  MAX_ACCOUNT_RECORD_BYTES?: string;
  MAX_ACCOUNT_EVENTS?: string;
  /** Enables /v1/admin/* (tier assignment). Unset ⇒ those routes answer 501. */
  ADMIN_TOKEN?: string;
  /** Enables the bundled-AI proxy's DeepSeek catalog. Unset ⇒ /v1/ai answers 501. */
  DEEPSEEK_API_KEY?: string;
  /** Key + webhook secret enable billing; the portal id gates portal only. */
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_PORTAL_CONFIGURATION_ID?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  /** Sign in with Apple. The key and its id are secrets; the ids are public. */
  APPLE_TEAM_ID?: string;
  APPLE_BUNDLE_ID?: string;
  /** The website's Services ID; without it only the system sheet works. */
  APPLE_SERVICES_ID?: string;
  APPLE_SIGN_IN_KEY_ID?: string;
  APPLE_SIGN_IN_KEY?: string;
  /** Where plugin reports are mailed. */
  OPERATOR_EMAIL?: string;
};

const APPLE_BUNDLE_ID = "com.readaware.app";

function r2BlobStore(bucket: R2Like): BlobStore {
  const path = (accountId: string, key: string) => `${accountId}/${key}`;
  return {
    async put(accountId, key, bytes, upload) {
      // A put replaces the object's custom metadata with what it passes, so
      // an untagged write also clears a tag an earlier upload left.
      await bucket.put(path(accountId, key), bytes, upload === undefined ? undefined : { customMetadata: { upload } });
    },
    async get(accountId, key) {
      const object = await bucket.get(path(accountId, key));
      return object
        ? { bytes: new Uint8Array(await object.arrayBuffer()), upload: object.customMetadata?.upload ?? null }
        : null;
    },
    async head(accountId, key) {
      const object = await bucket.head(path(accountId, key));
      return object ? object.size : null;
    },
    async stat(accountId, key) {
      const object = await bucket.head(path(accountId, key));
      return object ? { size: object.size, upload: object.customMetadata?.upload ?? null } : null;
    },
    async list(accountId, prefix) {
      const objects: Array<{ key: string; size: number; uploadedMs: number }> = [];
      const root = `${accountId}/`;
      let cursor: string | undefined;
      do {
        const page = await bucket.list({ prefix: `${root}${prefix}`, cursor });
        for (const object of page.objects) {
          objects.push({
            key: object.key.slice(root.length),
            size: object.size,
            uploadedMs: object.uploaded.getTime(),
          });
        }
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
      return objects;
    },
    async delete(accountId, key) {
      const head = await bucket.head(path(accountId, key));
      if (!head) return 0;
      await bucket.delete(path(accountId, key));
      return head.size;
    },
    async wipe(accountId) {
      let cursor: string | undefined;
      do {
        const page = await bucket.list({ prefix: `${accountId}/`, cursor });
        for (const object of page.objects) await bucket.delete(object.key);
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
    },
  };
}

function portsFromEnv(env: Env, ctx?: { waitUntil(promise: Promise<unknown>): void }): RelayPorts {
  const oauthProviders: Record<string, OAuthProvider> = {};
  if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
    oauthProviders.google = googleProvider(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET);
  }
  if (env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET) {
    oauthProviders.github = githubProvider(env.GITHUB_CLIENT_ID, env.GITHUB_CLIENT_SECRET);
  }
  const bundleId = env.APPLE_BUNDLE_ID ?? APPLE_BUNDLE_ID;
  const apple =
    env.APPLE_TEAM_ID && env.APPLE_SIGN_IN_KEY_ID && env.APPLE_SIGN_IN_KEY
      ? createAppleIdentity({
          teamId: env.APPLE_TEAM_ID,
          bundleId,
          servicesId: env.APPLE_SERVICES_ID,
          keyId: env.APPLE_SIGN_IN_KEY_ID,
          privateKey: env.APPLE_SIGN_IN_KEY,
          grants: new SqlAppleGrantStore(env.DB),
          now: () => Date.now(),
        })
      : null;
  if (apple?.web) oauthProviders.apple = apple.web;
  return {
    accounts: new SqlAccountStore(env.DB),
    rateLimits: new SqlRateLimitStore(env.DB),
    accountLimiter: {
      // Must match ACCOUNT_LIMITER's `simple.period` in wrangler.jsonc.
      periodSeconds: 60,
      allow: async (accountId) => (await env.ACCOUNT_LIMITER.limit({ key: accountId })).success,
    },
    mailboxFor: (accountId) => stubMailbox(env.MAILBOX.get(env.MAILBOX.idFromName(accountId))),
    blobs: r2BlobStore(env.BLOBS),
    aiUsage: new SqlAiUsageStore(env.DB),
    aiModels: env.DEEPSEEK_API_KEY ? deepseekModels(env.DEEPSEEK_API_KEY) : [],
    stripe:
      env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET
        ? {
            secretKey: env.STRIPE_SECRET_KEY,
            webhookSecret: env.STRIPE_WEBHOOK_SECRET,
            portalConfigurationId: env.STRIPE_PORTAL_CONFIGURATION_ID,
          }
        : null,
    appStore: { bundleId, rootCertificateSha256: APPLE_ROOT_CA_G3_SHA256 },
    apple,
    operatorMail:
      env.RESEND_API_KEY && env.MAIL_FROM && env.OPERATOR_EMAIL
        ? resendOperatorMail(env.RESEND_API_KEY, env.MAIL_FROM, env.OPERATOR_EMAIL)
        : null,
    // Payloads live beside the sync blobs under a prefix no account id can
    // collide with (account ids are UUIDs; "_reports" is not).
    reports: new SqlReportStore(env.DB, {
      put: async (id, payload) => {
        await env.BLOBS.put(`_reports/${id}.json`, payload);
      },
    }),
    magicLink:
      env.RESEND_API_KEY && env.MAIL_FROM
        ? resendMagicLinkSender(env.RESEND_API_KEY, env.MAIL_FROM, env.APP_ORIGIN ?? "https://readaware.app")
        : null,
    oauthProviders,
    config: {
      ...DEFAULT_CONFIG,
      echoMagicToken: env.MAGIC_LINK_ECHO === "1",
      appLinkScheme: env.APP_LINK_SCHEME === "readaware-dev" ? "readaware-dev" : "readaware",
      webAppOrigin: env.WEB_APP_ORIGIN ?? env.APP_ORIGIN ?? DEFAULT_CONFIG.webAppOrigin,
      relayOrigin: env.RELAY_ORIGIN ?? DEFAULT_CONFIG.relayOrigin,
      maxAccountBlobBytes: Number(env.MAX_ACCOUNT_BLOB_BYTES) || DEFAULT_CONFIG.maxAccountBlobBytes,
      maxAccountRecordBytes: Number(env.MAX_ACCOUNT_RECORD_BYTES) || DEFAULT_CONFIG.maxAccountRecordBytes,
      maxAccountEvents: Number(env.MAX_ACCOUNT_EVENTS) || DEFAULT_CONFIG.maxAccountEvents,
      adminToken: env.ADMIN_TOKEN ?? null,
    },
    now: () => Date.now(),
    waitUntil: ctx ? (promise) => ctx.waitUntil(promise) : undefined,
  };
}

export default {
  async fetch(request: Request, env: Env, ctx: { waitUntil(promise: Promise<unknown>): void }): Promise<Response> {
    return createRelayHandler(portsFromEnv(env, ctx))(request);
  },
  async scheduled(
    controller: { scheduledTime: number },
    env: Env,
    ctx: { waitUntil(promise: Promise<unknown>): void },
  ): Promise<void> {
    ctx.waitUntil(
      cleanupRelayStorage(new SqlAccountStore(env.DB), new SqlRateLimitStore(env.DB), controller.scheduledTime),
    );
  },
};
