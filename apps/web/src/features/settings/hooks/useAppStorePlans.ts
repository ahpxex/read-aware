/**
 * The App Store's plans for the signed-in account: their prices on this
 * storefront, buying one, restoring, and managing the subscription. A purchase
 * counts once the relay has it (platform/sync/app-store-delivery); when the
 * relay cannot be reached right then, the reader is told the plan follows,
 * because the App Store has already charged for it.
 */
import { useEffect, useState } from "react";
import { AppError, type BillingPlanId } from "@read-aware/core";
import { useToast } from "@read-aware/ui";
import { describeError, useTranslation } from "@/i18n";
import {
  appStorePlanPrices,
  manageAppStoreSubscriptions,
  purchaseAppStorePlan,
  restoreAppStorePurchases,
} from "@/platform/app-store";
import { createLogger } from "@/platform/logger";
import { deliverAppStoreTransactions } from "@/platform/sync/app-store-delivery";
import { RelayError } from "@/platform/sync/relay-client";
import { getSyncProfileSnapshot } from "@/platform/sync/sync-store";

const log = createLogger("app-store");

export type AppStorePlanPrices =
  | { status: "loading" }
  | { status: "error"; error: unknown }
  | { status: "ready"; prices: Partial<Record<BillingPlanId, string>> };

/** What the reader started and waits for. */
export type AppStoreWork = BillingPlanId | "restore" | "manage" | null;

export function useAppStorePlans(open: boolean) {
  const { t } = useTranslation(["settings", "common"]);
  const { toast } = useToast();
  const [prices, setPrices] = useState<AppStorePlanPrices>({ status: "loading" });
  const [asked, setAsked] = useState(0);
  const [work, setWork] = useState<AppStoreWork>(null);

  useEffect(() => {
    if (!open) return;
    let current = true;
    setPrices({ status: "loading" });
    appStorePlanPrices().then(
      (found) => {
        if (current) setPrices({ status: "ready", prices: found });
      },
      (error: unknown) => {
        log.error("the App Store's prices could not be read", error);
        if (current) setPrices({ status: "error", error });
      },
    );
    return () => {
      current = false;
    };
  }, [open, asked]);

  const perform = async (kind: Exclude<AppStoreWork, null>, action: () => Promise<void>) => {
    if (work) return;
    setWork(kind);
    try {
      await action();
    } catch (error) {
      log.error(`App Store: ${kind} failed`, error);
      toast({ variant: "destructive", description: describeError(error).body });
    } finally {
      setWork(null);
    }
  };

  /** Resolves true once the plan is on the account. */
  const purchase = async (plan: BillingPlanId): Promise<boolean> => {
    let done = false;
    await perform(plan, async () => {
      const accountId = getSyncProfileSnapshot()?.remoteAccountId;
      if (!accountId) throw new Error("no signed-in account to buy for");
      const bought = await purchaseAppStorePlan(plan, accountId);
      if (!bought) return;
      if (bought.state === "pending") {
        toast({ title: t("appStorePlans.pendingTitle"), description: t("appStorePlans.pending") });
        return;
      }
      try {
        await deliverAppStoreTransactions({ bought: bought.transaction, asked: true });
      } catch (error) {
        // Refused for good says why; anything else is delivered later.
        if (error instanceof AppError || (error instanceof RelayError && error.code)) throw error;
        log.warn("the purchase waits for the relay", error);
        toast({ variant: "success", description: t("appStorePlans.purchasedLater") });
        done = true;
        return;
      }
      toast({ variant: "success", description: t("appStorePlans.purchased") });
      done = true;
    });
    return done;
  };

  return {
    prices,
    work,
    reload: () => setAsked((count) => count + 1),
    purchase,
    restore: () =>
      perform("restore", async () => {
        if (!(await restoreAppStorePurchases())) return;
        const accepted = await deliverAppStoreTransactions({ asked: true });
        toast({ description: t(accepted > 0 ? "appStorePlans.restored" : "appStorePlans.nothingToRestore") });
      }),
    manage: () => perform("manage", manageAppStoreSubscriptions),
  };
}
