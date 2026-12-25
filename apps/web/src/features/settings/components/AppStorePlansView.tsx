/**
 * The paid plans as the App Store sells them, as pure presentation. Everything
 * App Review asks of a subscription is on it (guideline 3.1.2): each plan's
 * name, what it gives, its price and that it is for a month, how it renews and
 * is cancelled, restoring, and the terms and privacy policy.
 */
import type { BillingPlanId, SyncPlan, SyncTier } from "@read-aware/core";
import { SYNC_PLANS } from "@read-aware/core";
import { Button, InlineError, Spinner } from "@read-aware/ui";
import { describeError, formatBytes, useTranslation } from "@/i18n";
import { useExternalLink } from "@/hooks/useExternalLink";
import { siteBaseUrl } from "@/platform/site-url";
import type { AppStorePlanPrices, AppStoreWork } from "../hooks/useAppStorePlans";

/** Apple's standard licence, which the app is sold under. */
const TERMS_URL = "https://www.apple.com/legal/internet-services/itunes/dev/stdeula/";

const linkClassName = "text-fg-muted underline underline-offset-2 hover:text-fg";

type PaidPlan = SyncPlan & { tier: BillingPlanId };
const PAID_PLANS = SYNC_PLANS.filter((plan): plan is PaidPlan => plan.tier !== "free");

type AppStorePlansViewProps = {
  prices: AppStorePlanPrices;
  /** The plan the account holds; null until the relay says. */
  current: SyncTier | null;
  /** That plan is an App Store subscription, so another one replaces it. */
  subscribed: boolean;
  /** The plan that answers what the reader ran into. */
  suggested: BillingPlanId | null;
  work: AppStoreWork;
  onRetry: () => void;
  onPurchase: (plan: BillingPlanId) => void;
  onRestore: () => void;
  onManage: () => void;
};

export function AppStorePlansView({
  prices,
  current,
  subscribed,
  suggested,
  work,
  onRetry,
  onPurchase,
  onRestore,
  onManage,
}: AppStorePlansViewProps) {
  const { t } = useTranslation(["settings", "common"]);
  const openLink = useExternalLink();

  if (prices.status === "loading") {
    return (
      <div className="flex min-h-40 items-center justify-center">
        <Spinner size="sm" label={t("appStorePlans.loading")} />
      </div>
    );
  }
  if (prices.status === "error") {
    const failure = describeError(prices.error);
    return (
      <div className="mt-4">
        <InlineError onRetry={failure.retryable ? onRetry : undefined} retryLabel={t("common:errorBoundary.retry")}>
          {failure.body}
        </InlineError>
      </div>
    );
  }

  const sold = PAID_PLANS.filter(({ tier }) => prices.prices[tier] !== undefined);
  return (
    <div className="mt-2 min-h-0 flex-1 space-y-4 overflow-y-auto">
      <p className="text-sm leading-relaxed text-fg-muted">{t("appStorePlans.lead")}</p>
      {sold.length === 0 ? (
        <p className="text-sm text-fg">{t("appStorePlans.none")}</p>
      ) : (
        <ul className="border-y border-border">
          {sold.map((plan) => {
            const name = t(`dataSync.tier.${plan.tier}`);
            const isCurrent = current === plan.tier;
            return (
              <li
                key={plan.tier}
                aria-label={name}
                className="flex items-start justify-between gap-4 border-t border-border py-4 first:border-t-0"
              >
                <div className="min-w-0 space-y-1">
                  <p className="font-medium text-fg">{name}</p>
                  <p className="text-sm text-fg">{t("appStorePlans.perMonth", { price: prices.prices[plan.tier] })}</p>
                  <ul className="space-y-0.5 text-sm text-fg-muted">
                    <PlanFeatures plan={plan} />
                  </ul>
                </div>
                <Button
                  size="sm"
                  className="shrink-0"
                  variant={plan.tier === (suggested ?? "sync") && !isCurrent ? "solid" : "outline"}
                  disabled={work !== null || current === null || isCurrent}
                  aria-label={
                    isCurrent || work === plan.tier
                      ? undefined
                      : t(subscribed ? "appStorePlans.switchTo" : "appStorePlans.subscribeTo", { plan: name })
                  }
                  onClick={() => onPurchase(plan.tier)}
                >
                  {work === plan.tier
                    ? t("appStorePlans.working")
                    : isCurrent
                      ? t("appStorePlans.current")
                      : subscribed
                        ? t("appStorePlans.switch")
                        : t("appStorePlans.subscribe")}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <p className="text-caption leading-relaxed text-fg-muted">{t("appStorePlans.terms")}</p>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 text-caption">
        <a className={linkClassName} href={TERMS_URL} onClick={openLink}>
          {t("appStorePlans.termsLink")}
        </a>
        <a className={linkClassName} href={`${siteBaseUrl()}/privacy`} onClick={openLink}>
          {t("appStorePlans.privacyLink")}
        </a>
      </div>
      <div className="flex flex-wrap gap-2 pb-1">
        <Button size="sm" variant="outline" disabled={work !== null} onClick={onRestore}>
          {work === "restore" ? t("appStorePlans.working") : t("appStorePlans.restore")}
        </Button>
        {subscribed && (
          <Button size="sm" variant="ghost" disabled={work !== null} onClick={onManage}>
            {t("dataSync.billing.manage")}
          </Button>
        )}
      </div>
    </div>
  );
}

function PlanFeatures({ plan }: { plan: PaidPlan }) {
  const { t } = useTranslation("settings");
  const { maxAccountBlobBytes, maxBlobBytes, aiMonthlyCredits } = plan.limits;
  return (
    <>
      {maxAccountBlobBytes !== null && (
        <li>{t("appStorePlans.storage", { size: formatBytes(maxAccountBlobBytes) })}</li>
      )}
      {maxBlobBytes !== null && <li>{t("appStorePlans.bookSize", { size: formatBytes(maxBlobBytes) })}</li>}
      {aiMonthlyCredits === null ? (
        <li>{t("dataSync.offer.gain.aiUnlimited")}</li>
      ) : (
        aiMonthlyCredits > 0 && <li>{t("dataSync.offer.gain.aiNew", { count: aiMonthlyCredits })}</li>
      )}
    </>
  );
}
