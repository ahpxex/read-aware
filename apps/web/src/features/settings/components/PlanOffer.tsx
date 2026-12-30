/**
 * The one way a plan is offered: the moment's own line (what happened, what
 * still works), the plan that answers it with its monthly price, what it adds
 * over the account's limits, and one button — checkout for that plan, or the
 * subscription portal for an account that already pays. On iPhone and iPad the
 * button opens the App Store's plans, which state their own prices, so none is
 * shown here.
 *
 * Shown only where the reason is visible (a full library, a book too large,
 * no AI key and no built-in AI) and on the Account page's plan comparison,
 * never on routine screens. Without a purchase route (a plan bought where this
 * device cannot change it, a granted plan) it keeps the facts and drops the
 * price and the button.
 */
import type { ReactNode } from "react";
import type { TFunction } from "i18next";
import type { BillingPlanId } from "@read-aware/core";
import { Alert, Button, SettingsRow } from "@read-aware/ui";
import { formatBytes, formatNumber, useTranslation } from "@/i18n";
import { formatPlanPrice, type PlanGain, type PlanOffer as PlanOfferFacts } from "../lib/plan-value";

type PlanOfferProps = {
  offer: PlanOfferFacts;
  /** The moment's own line, before the plan: what happened and what still works. */
  lead?: ReactNode;
  /** A hand-off is running; the button waits. */
  busy?: boolean;
  onCheckout: (plan: BillingPlanId) => void;
  onOpenPortal: () => void;
  /** `row` is one row of a settings plate; a notice stands on its own. */
  layout?: "notice" | "row";
};

export function PlanOffer({ offer, lead, busy = false, onCheckout, onOpenPortal, layout = "notice" }: PlanOfferProps) {
  const { t, i18n } = useTranslation("settings");
  const plan = offer.plan;
  const planName = t(`dataSync.tier.${plan.tier}`);
  const buyable = plan.tier !== "free" ? plan.tier : null;

  const title =
    offer.route && offer.route !== "app-store"
      ? t("dataSync.offer.planWithPrice", {
          plan: planName,
          price: formatPlanPrice(plan.priceCentsMonthly, i18n.language),
        })
      : t("dataSync.offer.plan", { plan: planName });
  const gains = (
    <ul className="space-y-0.5">
      {offer.gains.map((gain) => (
        <li key={gain.kind}>{gainText(gain, t)}</li>
      ))}
    </ul>
  );
  const button = offer.route && buyable && (
    <Button
      size={layout === "row" ? "xs" : "sm"}
      disabled={busy}
      onClick={() => (offer.route === "portal" ? onOpenPortal() : onCheckout(buyable))}
    >
      {offer.route === "portal"
        ? t("dataSync.offer.changePlan")
        : offer.route === "app-store"
          ? t("dataSync.offer.seePlans")
          : t("dataSync.offer.upgradeTo", { plan: planName })}
    </Button>
  );

  if (layout === "row")
    return (
      <SettingsRow
        title={title}
        control={button}
        detail={
          <div
            role="note"
            className="space-y-1.5 pb-1 font-sans text-caption text-fg-subtle tabular-nums pointer-coarse:text-label"
          >
            {lead && <p className="text-fg-muted">{lead}</p>}
            {gains}
          </div>
        }
      />
    );
  return (
    <Alert role="note">
      <div className="space-y-2">
        {lead && <p className="text-fg">{lead}</p>}
        <p className="font-medium text-fg">{title}</p>
        {gains}
        {button && <div className="pt-1">{button}</div>}
      </div>
    </Alert>
  );
}

/** One added limit as a reader weighs it, with where the account stands now. */
function gainText(gain: PlanGain, t: TFunction<"settings">): string {
  switch (gain.kind) {
    case "storage":
      return gain.to === null
        ? t("dataSync.offer.gain.storageUnlimited", { from: formatBytes(gain.from ?? 0) })
        : t("dataSync.offer.gain.storage", { to: formatBytes(gain.to), from: formatBytes(gain.from ?? 0) });
    case "bookSize":
      return gain.to === null
        ? t("dataSync.offer.gain.bookSizeUnlimited", { from: formatBytes(gain.from ?? 0) })
        : t("dataSync.offer.gain.bookSize", { to: formatBytes(gain.to), from: formatBytes(gain.from ?? 0) });
    case "records":
      return gain.to === null
        ? t("dataSync.offer.gain.recordsUnlimited", { from: formatBytes(gain.from ?? 0) })
        : t("dataSync.offer.gain.records", { to: formatBytes(gain.to), from: formatBytes(gain.from ?? 0) });
    case "aiCredits":
      if (gain.to === null) return t("dataSync.offer.gain.aiUnlimited");
      return gain.from
        ? t("dataSync.offer.gain.aiMore", { count: gain.to, from: formatNumber(gain.from) })
        : t("dataSync.offer.gain.aiNew", { count: gain.to });
  }
}
