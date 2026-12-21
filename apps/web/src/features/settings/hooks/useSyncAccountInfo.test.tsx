/**
 * The relay account (email, plan, usage) as the Account page reads it:
 * `useSyncAccountInfo` over the shared account snapshot
 * (`platform/sync/account-info`). The relay is the stand-in here: its client
 * answers `account()`, and the scheduler's status says a relay account is
 * connected. An account the relay could not give (offline) is asked for
 * again once the connection is back, as the page promises.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { driveSyncStatus, type SyncStatusDriver } from "@tests/helpers/sync-status";
import { useSyncAccountInfo } from "./useSyncAccountInfo";

const ACCOUNT = {
  email: "reader@example.com",
  blobBytesUsed: 0,
  recordBytesUsed: 0,
  eventsUsed: 0,
  aiCreditsUsed: 0,
  tier: "free",
  hasBilling: false,
  limits: {},
};

let app: AppDom;
let sync: SyncStatusDriver;
let relayReachable: boolean;
let accountReads: number;

beforeEach(async () => {
  app = await installAppDom();
  relayReachable = false;
  accountReads = 0;
  sync = driveSyncStatus(
    { accountConnected: true, backend: "relay", lastSyncAt: 1_000 },
    {
      account: async () => {
        accountReads++;
        if (!relayReachable) throw new TypeError("Failed to fetch");
        return ACCOUNT as never;
      },
    },
  );
});
afterEach(async () => {
  sync.restore();
  await app.cleanup();
});

/** A sync cycle that reached the relay, as the scheduler publishes it. */
const completeCycle = () => sync.completeCycle();

function AccountLine() {
  const info = useSyncAccountInfo(true);
  return <p>{info ? `Plan for ${info.email}` : "Your plan and usage will show when you're back online."}</p>;
}

test("an account the relay could not give is read again when the network comes back", async () => {
  await app.render(<AccountLine />);
  await eventually(() => expect(accountReads).toBe(1));
  app.screen.getByText(/back online/);

  relayReachable = true;
  await act(async () => void app.window.dispatchEvent(new app.window.Event("online")));

  await app.screen.findByText("Plan for reader@example.com");
});

test("an account the relay could not give is read again after a sync cycle reaches the relay", async () => {
  await app.render(<AccountLine />);
  await eventually(() => expect(accountReads).toBe(1));

  // The relay was down while the device stayed online: no `online` event, but
  // the scheduler's next cycle completes.
  relayReachable = true;
  await completeCycle();

  await app.screen.findByText("Plan for reader@example.com");
});

test("an account already read is not asked for again on every cycle", async () => {
  relayReachable = true;
  await app.render(<AccountLine />);
  await app.screen.findByText("Plan for reader@example.com");

  await completeCycle();
  await act(async () => void app.window.dispatchEvent(new app.window.Event("online")));
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(accountReads).toBe(1);
});
