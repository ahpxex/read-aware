/**
 * The billing hand-offs, for every surface that offers a plan: checkout for a
 * named plan, the subscription portal, and the full pricing page. Each opens
 * a hosted page in the system browser. On iPhone and iPad the App Store sells
 * instead (platform/purchase-channel): checkout and pricing open its plans
 * inside the app, and the website's pages are never shown. A subscription is
 * managed where it was bought, so one from the App Store opens the App Store's
 * page on every device.
 *
 * Each hand-off runs as the host's "upgrade" or "billing" sync flow, so it is
 * serialized with sign-in, sign-out and account deletion, and settles a
 * plugin's pending request for the same flow.
 *
 * The relay's account is re-read right before the hand-off: what the button
 * promised is checked against the plan the account holds now (another device
 * may have upgraded since the page rendered), and the connection must not
 * change while the URL is minted.
 */
import { useState } from "react";
import { useSetAtom } from "jotai";
import { AppError, type BillingPlanId } from "@read-aware/core";
import { useToast } from "@read-aware/ui";
import { describeError, useTranslation } from "@/i18n";
import { manageAppStoreSubscriptions } from "@/platform/app-store";
import { openExternalUrl } from "@/platform/external-link";
import { createLogger } from "@/platform/logger";
import { purchaseChannel } from "@/platform/purchase-channel";
import { siteBaseUrl } from "@/platform/site-url";
import { getSyncConnectionBusy } from "@/platform/sync/connection-operation";
import { getSyncConnectionGeneration, getSyncStatusSnapshot, syncRelayClient } from "@/platform/sync/sync-scheduler";
import type { DomainActor } from "@/platform/domain-actor";
import { hostSyncFlows } from "@/services/sync";
import { appStorePlansAtom } from "@/state/ui";
import { managesSubscription, purchaseRoute } from "../lib/plan-value";

const log = createLogger("sync");

/** The App Store's subscriptions as a web page, for the devices that have no such sheet. */
const APP_STORE_SUBSCRIPTIONS_URL = "https://apps.apple.com/account/subscriptions";

/** App locale → the landing's path prefix (and the relay's checkout locale). */
const LANDING_LOCALE: Record<string, string> = {
  "zh-Hans": "zh",
  "zh-Hant": "zh-hant",
  ja: "ja",
  fr: "fr",
  de: "de",
  ru: "ru",
  es: "es",
  ko: "ko",
  "pt-BR": "pt-br",
  it: "it",
  tr: "tr",
};

type Handoff =
  /** Checkout for this plan; an account already subscribed goes to the portal. */
  | { kind: "checkout"; plan: BillingPlanId }
  | { kind: "portal" }
  /** The landing's plan comparison, bound to this account by a billing ticket. */
  | { kind: "pricing" };

export function usePlanPurchase() {
  const { t, i18n } = useTranslation("settings");
  const { toast } = useToast();
  const [working, setWorking] = useState(false);
  const openAppStorePlans = useSetAtom(appStorePlansAtom);

  const handOff = async (handoff: Handoff, origin?: DomainActor) => {
    setWorking(true);
    try {
      await hostSyncFlows.run(
        handoff.kind === "portal" ? "billing" : "upgrade",
        async (signal) => {
          const channel = purchaseChannel();
          const status = getSyncStatusSnapshot();
          if (!status.accountConnected || status.backend !== "relay" || getSyncConnectionBusy())
            throw new AppError("ui/unavailable", "No available relay account");
          const client = syncRelayClient();
          const generation = getSyncConnectionGeneration();
          const account = await client.account();
          if (account.tier === "staff") throw new AppError("ui/unavailable", "Staff plans are not sold");
          const facts = {
            tier: account.tier,
            hasBilling: account.hasBilling ?? false,
            planSource: account.planSource ?? null,
            limits: account.limits,
          };
          const stillCurrent = () => {
            signal?.throwIfAborted();
            if (generation !== getSyncConnectionGeneration() || getSyncConnectionBusy())
              throw new AppError("ui/superseded", "Sync account changed before external handoff");
          };
          if (handoff.kind === "portal" && facts.planSource === "app-store") {
            stillCurrent();
            if (channel === "app-store") await manageAppStoreSubscriptions();
            else await openExternalUrl(APP_STORE_SUBSCRIPTIONS_URL);
            return;
          }
          if (channel === "app-store") {
            if (handoff.kind === "portal" || purchaseRoute(facts, channel) === null)
              throw new AppError("ui/unavailable", "This plan was not bought in the App Store");
            stillCurrent();
            openAppStorePlans({ plan: handoff.kind === "checkout" ? handoff.plan : null });
            return;
          }
          // The App Store's subscription would keep charging beside a second one.
          if (handoff.kind === "checkout" && managesSubscription(facts, channel) && !facts.hasBilling)
            throw new AppError("ui/unavailable", "This account subscribes through the App Store");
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
          stillCurrent();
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
    /** Start checkout for `plan` (the portal for an account already subscribed), or open the App Store's plans at it. */
    checkout: (plan: BillingPlanId, origin?: DomainActor) => handOff({ kind: "checkout", plan }, origin),
    /** Manage the subscription where it was bought. */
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
