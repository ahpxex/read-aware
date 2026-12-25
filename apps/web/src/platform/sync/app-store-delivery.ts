/**
 * Bringing the App Store's transactions to the relay, which turns them into
 * the account's plan. StoreKit keeps a transaction until it is finished, and
 * this finishes one only once the relay has it, so a purchase made offline, or
 * while the relay is down, is delivered later rather than lost.
 *
 * `startAppStoreDelivery` runs for the app's lifetime: at launch, when an
 * account signs in, when the App Store brings something new, and again after
 * the next successful sync when a delivery failed. The plans dialog delivers
 * by itself what the reader just bought or restored.
 */
import { AppError, ERR_APP_STORE_CLAIMED, ERR_APP_STORE_UNCONFIRMED } from "@read-aware/core";
import {
  appStoreTransactions,
  finishAppStoreTransactions,
  onAppStoreTransactions,
  type AppStoreTransaction,
} from "../app-store";
import { createLogger } from "../logger";
import { purchaseChannel } from "../purchase-channel";
import { refreshSyncAccountInfo } from "./account-info";
import { RelayError } from "./relay-client";
import {
  getSyncConnectionGeneration,
  getSyncStatusSnapshot,
  subscribeSyncStatus,
  syncRelayClient,
} from "./sync-scheduler";

const log = createLogger("app-store");

/** What this connection's relay already answered for, by signed transaction. */
let answered = { generation: -1, signed: new Set<string>() };
/** One delivery at a time: a transaction is claimed once, then finished. */
let queue: Promise<unknown> = Promise.resolve();

const relayConnected = () => {
  const status = getSyncStatusSnapshot();
  return status.accountConnected && status.backend === "relay";
};

/**
 * Deliver what the App Store holds, and `bought` with it, to the signed-in
 * account. Resolves to how many subscriptions the relay accepted for it. A
 * subscription that belongs to another ReadAware account stays there and fails
 * with `app-store/claimed-by-another` when `asked`, the reader waiting for it;
 * so does one the relay refuses, with `app-store/unconfirmed`.
 */
export function deliverAppStoreTransactions(
  options: { bought?: AppStoreTransaction; asked?: boolean } = {},
): Promise<number> {
  const run = queue.then(() => deliver(options));
  // The caller hears of a failure; the next delivery only waits for this one to end.
  queue = run.catch(() => undefined);
  return run;
}

async function deliver({ bought, asked = false }: { bought?: AppStoreTransaction; asked?: boolean }): Promise<number> {
  if (purchaseChannel() !== "app-store" || !relayConnected()) return 0;
  const generation = getSyncConnectionGeneration();
  if (answered.generation !== generation) answered = { generation, signed: new Set() };
  const seen = answered.signed;
  const held = await appStoreTransactions();
  const all = bought && !held.some(({ id }) => id === bought.id) ? [...held, bought] : held;
  const due = asked ? all : all.filter(({ signed }) => !seen.has(signed));
  if (due.length === 0) return 0;

  const client = syncRelayClient();
  const delivered: string[] = [];
  let accepted = 0;
  let elsewhere: unknown = null;
  let refused: unknown = null;
  let failure: unknown = null;
  for (const transaction of due) {
    if (generation !== getSyncConnectionGeneration()) break;
    try {
      await client.claimAppStoreSubscription(transaction.signed);
      accepted++;
      delivered.push(transaction.id);
      seen.add(transaction.signed);
    } catch (error) {
      if (error instanceof RelayError && error.code === ERR_APP_STORE_CLAIMED) {
        // The relay knows it: it serves the account that claimed it first.
        elsewhere = error;
        delivered.push(transaction.id);
        seen.add(transaction.signed);
      } else if (error instanceof RelayError && error.status === 400) {
        // Asking again would be refused again. It stays unfinished, so a later
        // version of the app or the relay can still take it.
        log.error("the relay refused an App Store transaction", error);
        seen.add(transaction.signed);
        // What was just bought counts by itself, whatever else was accepted.
        if (!bought || transaction.id === bought.id) refused = error;
      } else {
        failure ??= error;
      }
    }
  }
  if (delivered.length > 0) {
    // Unfinished, the App Store repeats them at the next launch: no harm.
    await finishAppStoreTransactions(delivered).catch((error: unknown) =>
      log.warn("could not finish App Store transactions", error),
    );
  }
  if (accepted > 0) await refreshSyncAccountInfo();
  if (failure) throw failure;
  if (asked && accepted === 0 && elsewhere) throw elsewhere;
  if (asked && refused && (bought || accepted === 0)) {
    throw new AppError(ERR_APP_STORE_UNCONFIRMED, "the relay refused the App Store transaction", { cause: refused });
  }
  return accepted;
}

export function startAppStoreDelivery(): () => void {
  if (purchaseChannel() !== "app-store") return () => undefined;
  let stopped = false;
  let owed = true;
  let triedFor = { generation: -1, lastSyncAt: null as number | null };

  const attempt = () => {
    if (stopped || !relayConnected()) return;
    owed = false;
    triedFor = { generation: getSyncConnectionGeneration(), lastSyncAt: getSyncStatusSnapshot().lastSyncAt };
    deliverAppStoreTransactions().catch((error: unknown) => {
      owed = true;
      log.warn("App Store transactions wait for the next sync", error);
    });
  };
  const follow = () => {
    const signedIn = getSyncConnectionGeneration() !== triedFor.generation;
    const reached = getSyncStatusSnapshot().lastSyncAt !== triedFor.lastSyncAt;
    if (signedIn || (owed && reached)) attempt();
  };

  const stopStatus = subscribeSyncStatus(follow);
  let stopEvents: (() => void) | null = null;
  onAppStoreTransactions(attempt)
    .then((stop) => {
      if (stopped) stop();
      else stopEvents = stop;
    })
    .catch((error: unknown) => log.error("cannot hear the App Store; it is read at the next launch", error));
  attempt();
  return () => {
    stopped = true;
    stopStatus();
    stopEvents?.();
  };
}
