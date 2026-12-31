/**
 * Signing in to sync as the desktop app runs it: the connect dialog over the
 * connection hook, the stored sync profile (`sync_profile_get`) and the relay,
 * which stands in for the sign-in service (`requestMagicLink`). A failed
 * request says what went wrong in the app's words, with the advice that fits.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { AuthRequestResponse } from "@read-aware/core";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { standInIPhone } from "@tests/helpers/ios-device";
import { driveSyncStatus, type SyncStatusDriver } from "@tests/helpers/sync-status";
import { disabled } from "@/features/sync/components/sync.fixtures";
import { RelayError } from "@/platform/sync/relay-client";
import { useSyncConnection } from "../hooks/useSyncConnection";
import { SyncConnectDialog } from "./SyncConnectDialog";

let app: AppDom;
let sync: SyncStatusDriver;
let requestLink: () => Promise<AuthRequestResponse>;

beforeEach(async () => {
  app = await installAppDom();
  app.native.answer("sync_profile_get", {
    syncEnabled: false,
    remoteAccountId: null,
    encryptionKeyRef: null,
    lastPushAt: null,
    lastPullAt: null,
  });
  requestLink = async () => ({ ok: true });
  sync = driveSyncStatus(disabled, { requestMagicLink: () => requestLink() });
});
afterEach(async () => {
  sync.restore();
  await app.cleanup();
});

function SignIn() {
  return <SyncConnectDialog open onClose={() => undefined} sync={useSyncConnection()} />;
}

async function sendLink() {
  await app.render(<SignIn />);
  // The dialog takes focus once it has entered; typing starts after that.
  await eventually(() => expect(app.screen.getByRole("dialog").contains(app.document.activeElement)).toBe(true));
  await app.user.click(await app.screen.findByRole("button", { name: "Continue" }));
  await app.user.type(app.screen.getByRole("textbox", { name: "Email" }), "reader@example.com");
  await app.user.click(app.screen.getByRole("button", { name: "Send sign-in link" }));
}

/** The link is asked for and refused: the toast that says why. */
async function sendRefused() {
  await sendLink();
  return app.screen.findByRole("status");
}

test("a sign-in link the sync server can't be reached for says to check the connection, not the address", async () => {
  requestLink = async () => {
    throw new TypeError("Failed to fetch");
  };

  const toast = await sendRefused();

  expect(toast.textContent).toContain("Can’t reach the sync server. Check your connection and try again.");
  expect(toast.textContent).not.toContain("Check the address");
});

test("sign-in links the sync server is refusing for now say to wait before asking again", async () => {
  requestLink = async () => {
    throw new RelayError(429, "too many requests");
  };

  const toast = await sendRefused();

  expect(toast.textContent).toContain("Too many sign-in links were requested. Wait a few minutes, then try again.");
  expect(toast.textContent).not.toContain("too many requests");
});

test("a sign-in link the sync server is down for says so", async () => {
  requestLink = async () => {
    throw new RelayError(502, "bad gateway");
  };

  const toast = await sendRefused();

  expect(toast.textContent).toContain("The sync server is temporarily unavailable. Try again in a moment.");
});

test("an address the sync server turns down is the address to check", async () => {
  requestLink = async () => {
    throw new RelayError(400, "invalid email");
  };

  const toast = await sendRefused();

  expect(toast.textContent).toContain("Couldn’t send the sign-in link");
  expect(toast.textContent).toContain("Check the address and try again.");
  expect(toast.textContent).not.toContain("invalid email");
});

test("a sign-in link that was sent moves on to the token step", async () => {
  await sendLink();

  expect(await app.screen.findByRole("textbox", { name: "Sign-in link or token" })).toBeDefined();
});

async function openSignIn() {
  await app.render(<SignIn />);
  await app.user.click(await app.screen.findByRole("button", { name: "Continue" }));
}

test("on iPhone, Sign in with Apple happens in the system's sheet and its token signs in here", async () => {
  const leaveIPhone = standInIPhone();
  const realFetch = globalThis.fetch;
  try {
    const sent: Array<{ path: string; body: Record<string, string> }> = [];
    globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
      sent.push({ path: new URL(input).pathname, body: JSON.parse(init?.body as string) });
      if (sent.length === 1) return Response.json({ token: "one-time-token" });
      return Response.json({ error: "expired" }, { status: 401 });
    }) as typeof fetch;
    app.native
      .answer("apple_sign_in", { identityToken: "id-token", authorizationCode: "code" })
      .answer("device_identity", { name: "iPhone", platform: "ios" });
    await openSignIn();
    await app.user.click(app.screen.getByRole("button", { name: "Continue with Apple" }));

    await eventually(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({ path: "/v1/auth/verify", body: { token: "one-time-token" } });
    expect(sent[0]).toMatchObject({
      path: "/v1/auth/apple",
      body: { identityToken: "id-token", authorizationCode: "code" },
    });
    // Apple signs the hash of the nonce the relay is told.
    const [{ nonceHash }] = app.native.callsTo("apple_sign_in") as Array<{ nonceHash: string }>;
    expect(new Bun.CryptoHasher("sha256").update(sent[0]!.body.nonce!).digest("hex")).toBe(nonceHash!);
  } finally {
    globalThis.fetch = realFetch;
    leaveIPhone();
  }
});

test("on iPhone, Google signs in inside the app, and closing the sheet leaves the choice open", async () => {
  const leaveIPhone = standInIPhone();
  try {
    app.native.answer("web_sign_in", null);
    await openSignIn();
    await app.user.click(app.screen.getByRole("button", { name: "Continue with Google" }));

    const [call] = app.native.callsTo("web_sign_in") as Array<{ url: string; callbackScheme: string }>;
    expect(call!.url).toContain("/v1/auth/oauth/google/start");
    expect(call!.callbackScheme).toBe("readaware");
    const google = app.screen.getByRole("button", { name: "Continue with Google" });
    await eventually(() => expect(google.hasAttribute("disabled")).toBe(false));
    expect(app.screen.queryByRole("status")).toBeNull();
  } finally {
    leaveIPhone();
  }
});

const errorOf = (field: HTMLElement) => {
  expect(field.getAttribute("aria-invalid")).toBe("true");
  return app.document.getElementById(field.getAttribute("aria-describedby")!)?.textContent;
};

test("Enter goes on in each step, and what is missing is said on its field", async () => {
  let links = 0;
  requestLink = async () => {
    links++;
    return { ok: true };
  };
  await openSignIn();
  const email = app.screen.getByRole("textbox", { name: "Email" });
  await app.user.click(app.screen.getByRole("button", { name: "Send sign-in link" }));
  expect(errorOf(email)).toBe("Enter your email address first.");
  expect(app.document.activeElement).toBe(email);
  expect(links).toBe(0);
  await app.user.type(email, "reader@example.com");
  expect(email.getAttribute("aria-invalid")).not.toBe("true");
  await app.user.keyboard("{Enter}");

  const token = await app.screen.findByRole("textbox", { name: "Sign-in link or token" });
  expect(links).toBe(1);
  await app.user.click(token);
  await app.user.keyboard("{Enter}");
  expect(errorOf(token)).toBe("Paste the sign-in link or token first.");
  expect(app.document.activeElement).toBe(token);
});
