/**
 * Signing in through the sheets iPhone and iPad provide, without leaving the
 * app: Sign in with Apple, and a website's sign-in (Google, GitHub) in the
 * system's own browser sheet. Each ends in the same one-time token a sign-in
 * link carries, for the connect dialog to verify; null when the reader closed
 * the sheet.
 */
import { AppError, ERR_SIGN_IN_SHEET_FAILED } from "@read-aware/core";
import { appLinkScheme } from "../app-identity";
import { isIOS, isTauri } from "../environment";
import { invoke } from "../ipc";
import { createRelayClient } from "./relay-client";
import { parseSyncLoginUrl } from "./sync-login-link";
import { relayBaseUrl } from "./sync-scheduler";

export type SignInProvider = "apple" | "google" | "github";

export const hasSignInSheet = () => isTauri() && isIOS();

/** The page that signs in through `provider`, in the app's language. */
export const signInPageUrl = (provider: SignInProvider, language: string) =>
  `${relayBaseUrl()}/v1/auth/oauth/${provider}/start?lang=${encodeURIComponent(language)}`;

const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

async function signInWithApple(): Promise<string | null> {
  // Apple signs the hash into the identity token and the relay is told the
  // nonce, so a token taken from another request opens nothing.
  const nonce = hex(crypto.getRandomValues(new Uint8Array(32)));
  const nonceHash = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(nonce))));
  const credential = await invoke<{ identityToken: string; authorizationCode: string } | null>("apple_sign_in", {
    nonceHash,
  });
  if (!credential) return null;
  const relay = createRelayClient({ baseUrl: relayBaseUrl(), session: () => null });
  return relay.signInWithApple({ ...credential, nonce });
}

export async function signInWithSheet(provider: SignInProvider, language: string): Promise<string | null> {
  if (provider === "apple") return signInWithApple();
  const link = await invoke<string | null>("web_sign_in", {
    url: signInPageUrl(provider, language),
    callbackScheme: appLinkScheme(),
  });
  if (!link) return null;
  const token = parseSyncLoginUrl(link);
  if (!token) throw new AppError(ERR_SIGN_IN_SHEET_FAILED, "the sign-in page ended without a token");
  return token;
}
