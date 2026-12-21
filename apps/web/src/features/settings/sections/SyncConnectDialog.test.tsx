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

  expect(toast.textContent).toContain("Can't reach the sync server. Check your connection and try again.");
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

  expect(toast.textContent).toContain("Couldn't send the sign-in link. Check the address and try again.");
  expect(toast.textContent).not.toContain("invalid email");
});

test("a sign-in link that was sent moves on to the token step", async () => {
  await sendLink();

  expect(await app.screen.findByRole("textbox", { name: "Sign-in link or token" })).toBeDefined();
});
