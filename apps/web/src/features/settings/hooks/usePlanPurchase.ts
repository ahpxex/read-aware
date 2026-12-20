/**
 * The billing hand-offs, for every surface that offers a plan: checkout for a
 * named plan, the subscription portal, and the full pricing page. Each opens
 * a hosted page in the system browser, and each runs as the host's "upgrade"
 * or "billing" sync flow, so it is serialized with sign-in, sign-out and
 * account deletion, and settles a plugin's pending request for the same flow.
 *
 * The relay's account is re-read right before the hand-off: what the button
 * promised is checked against the plan the account holds now (another device
 * may have upgraded since the page rendered), and the connection must not
 * change while the URL is minted.
 */
import { useState } from "react";
import { AppError, type BillingPlanId } from "@read-aware/core";
import { useToast } from "@read-aware/ui";
import { describeError, useTranslation } from "../../../i18n";
import { openExternalUrl } from "../../../platform/external-link";
import { createLogger } from "../../../platform/logger";
import { siteBaseUrl } from "../../../platform/site-url";
import { getSyncConnectionBusy } from "../../../platform/sync/connection-operation";
import {
  getSyncConnectionGeneration,
  getSyncStatusSnapshot,
  syncRelayClient,
} from "../../../platform/sync/sync-scheduler";
import type { DomainActor } from "../../../platform/domain-actor";
import { hostSyncFlows } from "../../../services/sync";

const log = createLogger("sync");

/** App locale → the landing's path prefix (and the relay's checkout locale). */
const LANDING_LOCALE: Record<string, string> = {
  "zh-Hans": "zh",
  "zh-Hant": "zh-hant",
  ja: "ja",
  fr: "fr",
  de: "de",
  ru: "ru",
  es: "es",
};

type Handoff =
  /** Checkout for this plan; an account already subscribed goes to the portal. */
  | { kind: "checkout"; plan: BillingPlanId }
  | { kind: "portal" }
  /** The landing's plan comparison, bound to this account by a billing ticket. */
  | { kind: "pricing" };

export function usePlanPurchase(purchaseAllowed: boolean) {
  const { t, i18n } = useTranslation("settings");
  const { toast } = useToast();
  const [working, setWorking] = useState(false);

  const handOff = async (handoff: Handoff, origin?: DomainActor) => {
    setWorking(true);
    try {
      await hostSyncFlows.run(
        handoff.kind === "portal" ? "billing" : "upgrade",
        async (signal) => {
          if (!purchaseAllowed) throw new AppError("ui/unavailable", "External purchases are unavailable");
          const status = getSyncStatusSnapshot();
          if (!status.accountConnected || status.backend !== "relay" || getSyncConnectionBusy())
            throw new AppError("ui/unavailable", "No available relay account");
          const client = syncRelayClient();
          const generation = getSyncConnectionGeneration();
          const account = await client.account();
          if (account.tier === "staff") throw new AppError("ui/unavailable", "Staff plans are not sold");
          // A current subscription changes plans in the portal: a second
          // checkout would mint a second subscription (the relay refuses it).
          const subscribed = account.tier !== "free" && account.hasBilling;
          const locale = LANDING_LOCALE[i18n.language];
          let target: string;
          if (handoff.kind === "portal" || (handoff.kind === "checkout" && subscribed)) {
            if (!account.hasBilling) throw new AppError("ui/unavailable", "This account has no subscription");
            target = await client.createPortal();
          } else if (handoff.kind === "checkout") {
            target = await client.createCheckout(handoff.plan, { locale, ticket: await billingTicket() });
          } else {
            if (account.tier !== "free") throw new AppError("ui/unavailable", "This account already has a plan");
            target = `${siteBaseUrl()}${locale ? `/${locale}` : ""}/pricing`;
            const ticket = await billingTicket();
            if (ticket) target += `#upgrade=${encodeURIComponent(ticket)}`;
          }
          signal?.throwIfAborted();
          if (generation !== getSyncConnectionGeneration() || getSyncConnectionBusy())
            throw new AppError("ui/superseded", "Sync account changed before external handoff");
          await openExternalUrl(target);
        },
        false,
        origin,
      );
    } catch (error) {
      log.error("billing hand-off failed", error);
      toast({
        variant: "destructive",
        title: t("dataSync.noticeError"),
        description: describeError(error, { fallback: t("dataSync.billing.failed") }).body,
      });
    } finally {
      setWorking(false);
    }
  };

  return {
    working,
    /** Start checkout for `plan` (the portal for an account already subscribed). */
    checkout: (plan: BillingPlanId, origin?: DomainActor) => handOff({ kind: "checkout", plan }, origin),
    openPortal: (origin?: DomainActor) => handOff({ kind: "portal" }, origin),
    /** The full comparison, for a plugin's "upgrade" request that names no plan. */
    openPricing: (origin?: DomainActor) => handOff({ kind: "pricing" }, origin),
  };
}

/**
 * A short-lived ticket binding the hosted page to this account, so the paid
 * checkout returns to the app. Older or unreachable relays have none; the
 * checkout then falls back to the session bearer and the pricing page to the
 * email-keyed web flow, both of which still fulfil the purchase.
 */
async function billingTicket(): Promise<string | undefined> {
  try {
    return await syncRelayClient().billingTicket();
  } catch (error) {
    log.warn("billing ticket unavailable; continuing without the app return", error);
    return undefined;
  }
}
