/**
 * App Store subscriptions: the paid plans as iPhone and iPad sell them.
 *
 * Two paths bring the same thing here, a transaction the App Store signed
 * (JWS): the buyer's device right after the purchase and at every launch, and
 * the App Store's own server notifications (V2) for renewals, refunds and
 * failed payments that happen while no device is listening. Either is enough,
 * each repairs the other, and both are safe to repeat. The signature is the
 * whole proof, so no shared secret and no call to Apple is involved.
 *
 * A subscription belongs to the ReadAware account that bought it: the app
 * names it in the purchase (`appAccountToken` is the account id), and the first
 * claim binds the row. Another account signed in on the same phone cannot take
 * it over. Once its account is deleted, the subscription (which only the reader
 * can cancel, in the App Store) may be claimed again by a new one, with what is
 * known of it: a refund, and the built-in AI it has spent this month.
 */
import { X509Certificate } from "node:crypto";
import { planOfAppStoreProduct } from "@read-aware/core";
import type { AccountStore, AppStoreEnvironment, AppStorePorts, AppStoreSubscriptionState } from "./ports";

/** Apple Root CA - G3 (https://www.apple.com/certificateauthority/). */
export const APPLE_ROOT_CA_G3_SHA256 = "63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179";

export class AppStoreSignatureError extends Error {
  constructor(message: string) {
    super(`app store: ${message}`);
    this.name = "AppStoreSignatureError";
  }
}

type Json = Record<string, unknown>;

const asRecord = (value: unknown): Json | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : null;

/** DER-encoded object identifiers of Apple's marker extensions. */
const LEAF_MARKER = "060a2a864886f76364060b01"; // 1.2.840.113635.100.6.11.1
const INTERMEDIATE_MARKER = "060a2a864886f76364060201"; // 1.2.840.113635.100.6.2.1

function base64UrlBytes(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

const hex = (bytes: Uint8Array): string => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

function parseJson(bytes: Uint8Array): Json {
  const value = asRecord(JSON.parse(new TextDecoder().decode(bytes)));
  if (!value) throw new AppStoreSignatureError("not a JSON object");
  return value;
}

/**
 * The payload of an App Store JWS, once its certificate chain leads to Apple's
 * root, carries Apple's App Store markers, was valid when it signed, and the
 * signature is the leaf's.
 */
export async function verifySignedPayload(jws: string, ports: AppStorePorts): Promise<Json> {
  try {
    const parts = jws.split(".");
    if (parts.length !== 3) throw new AppStoreSignatureError("not a compact JWS");
    const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string];
    const header = parseJson(base64UrlBytes(encodedHeader));
    if (header.alg !== "ES256") throw new AppStoreSignatureError("unexpected algorithm");
    const chain = header.x5c;
    if (!Array.isArray(chain) || chain.length !== 3 || !chain.every((item) => typeof item === "string")) {
      throw new AppStoreSignatureError("unexpected certificate chain");
    }
    const [leaf, intermediate, root] = chain.map((item: string) => new X509Certificate(base64UrlBytes(item))) as [
      X509Certificate,
      X509Certificate,
      X509Certificate,
    ];
    const rootHash = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(root.raw))));
    if (rootHash !== ports.rootCertificateSha256) throw new AppStoreSignatureError("not Apple's root certificate");
    if (!intermediate.verify(root.publicKey) || !leaf.verify(intermediate.publicKey)) {
      throw new AppStoreSignatureError("broken certificate chain");
    }
    if (
      !hex(new Uint8Array(leaf.raw)).includes(LEAF_MARKER) ||
      !hex(new Uint8Array(intermediate.raw)).includes(INTERMEDIATE_MARKER)
    ) {
      throw new AppStoreSignatureError("not an App Store signing certificate");
    }

    const payload = parseJson(base64UrlBytes(encodedPayload));
    const signedAt = payload.signedDate;
    if (typeof signedAt !== "number") throw new AppStoreSignatureError("no signing date");
    for (const certificate of [leaf, intermediate, root]) {
      if (signedAt < Date.parse(certificate.validFrom) || signedAt > Date.parse(certificate.validTo)) {
        throw new AppStoreSignatureError("signed outside the certificate's validity");
      }
    }

    const key = await crypto.subtle.importKey(
      "spki",
      new Uint8Array(leaf.publicKey.export({ type: "spki", format: "der" })),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    const valid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      base64UrlBytes(encodedSignature),
      new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`),
    );
    if (!valid) throw new AppStoreSignatureError("wrong signature");
    return payload;
  } catch (error) {
    if (error instanceof AppStoreSignatureError) throw error;
    // Undecodable base64, JSON or certificates: the sender's bytes, not our fault.
    throw new AppStoreSignatureError(`unreadable (${error instanceof Error ? error.message : String(error)})`);
  }
}

type SignedSubscription = {
  state: AppStoreSubscriptionState;
  /** The ReadAware account the purchase named. */
  accountToken: string | null;
};

const environmentOf = (value: unknown): AppStoreEnvironment | null =>
  value === "Production" || value === "Sandbox" ? value : null;

/** A verified transaction as a subscription to one of our plans; null when it is anything else. */
function subscriptionOf(transaction: Json, ports: AppStorePorts): SignedSubscription | null {
  const environment = environmentOf(transaction.environment);
  const plan = typeof transaction.productId === "string" ? planOfAppStoreProduct(transaction.productId) : null;
  if (
    transaction.bundleId !== ports.bundleId ||
    !environment ||
    !plan ||
    // Replaced by an upgrade in the same subscription, which has its own transaction.
    transaction.isUpgraded === true ||
    typeof transaction.originalTransactionId !== "string" ||
    typeof transaction.purchaseDate !== "number" ||
    typeof transaction.expiresDate !== "number" ||
    typeof transaction.signedDate !== "number"
  ) {
    return null;
  }
  const revokedAt = typeof transaction.revocationDate === "number" ? transaction.revocationDate : null;
  return {
    state: {
      environment,
      originalTransactionId: transaction.originalTransactionId,
      tier: plan,
      expiresAtMs: revokedAt ?? transaction.expiresDate,
      revoked: revokedAt !== null,
      purchasedAtMs: transaction.purchaseDate,
      signedAtMs: transaction.signedDate,
    },
    // StoreKit writes UUIDs in upper case; account ids are lower case.
    accountToken: typeof transaction.appAccountToken === "string" ? transaction.appAccountToken.toLowerCase() : null,
  };
}

export type ClaimOutcome = "granted" | "claimed-by-another" | "not-a-plan";

/** A device hands in a transaction for the account it is signed in to. */
export async function claimAppStoreTransaction(
  accounts: AccountStore,
  ports: AppStorePorts,
  accountId: string,
  signedTransaction: string,
): Promise<ClaimOutcome> {
  const subscription = subscriptionOf(await verifySignedPayload(signedTransaction, ports), ports);
  if (!subscription) return "not-a-plan";
  const { state, accountToken } = subscription;
  const owner = await accounts.appStoreSubscriptionOwner(state.environment, state.originalTransactionId);
  // Bought for another account that has not claimed it yet: it still may.
  if (!owner && accountToken && accountToken !== accountId && (await accounts.get(accountToken))) {
    return "claimed-by-another";
  }
  return (await accounts.putAppStoreSubscription(accountId, state)) ? "granted" : "claimed-by-another";
}

/**
 * One server notification (V2). What happened is read off the transaction it
 * carries rather than its type, so an unknown type still brings the row up to
 * date. The one fact the transaction lacks is the grace period of a failed
 * payment, which the renewal info has.
 */
export async function applyAppStoreNotification(
  accounts: AccountStore,
  ports: AppStorePorts,
  signedPayload: string,
  nowMs: number,
): Promise<void> {
  const notification = await verifySignedPayload(signedPayload, ports);
  const data = asRecord(notification.data);
  if (!data || data.bundleId !== ports.bundleId || typeof data.signedTransactionInfo !== "string") return;
  const subscription = subscriptionOf(await verifySignedPayload(data.signedTransactionInfo, ports), ports);
  if (!subscription) return;
  const { state, accountToken } = subscription;
  if (!state.revoked && typeof data.signedRenewalInfo === "string") {
    const graceEnd = (await verifySignedPayload(data.signedRenewalInfo, ports)).gracePeriodExpiresDate;
    if (typeof graceEnd === "number" && graceEnd > nowMs) state.expiresAtMs = Math.max(state.expiresAtMs, graceEnd);
  }
  const owner =
    (await accounts.appStoreSubscriptionOwner(state.environment, state.originalTransactionId)) ??
    (accountToken ? (await accounts.get(accountToken))?.id : undefined);
  // With nobody to grant it to (the account was deleted) it is still noted: a
  // later claim must find a refund that came in between.
  await accounts.putAppStoreSubscription(owner ?? null, state);
}
