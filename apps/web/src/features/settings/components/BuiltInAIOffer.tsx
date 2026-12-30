import { useTranslation } from "@/i18n";
import type { AISetup } from "../hooks/useAISetup";
import { PlanOffer } from "./PlanOffer";

/** The plan that brings built-in AI, where a reader has no key of their own and a plan without it. */
export function BuiltInAIOffer({ setup: { offer, purchase } }: { setup: AISetup }) {
  const { t } = useTranslation("settings");
  if (!offer) return null;
  return (
    <PlanOffer
      offer={offer}
      lead={t("dataSync.offer.builtInAi", { plan: t(`dataSync.tier.${offer.plan.tier}`) })}
      busy={purchase.working}
      // Both hand-offs report their own failures (toast + log).
      onCheckout={(plan) => void purchase.checkout(plan)}
      onOpenPortal={() => void purchase.openPortal()}
    />
  );
}
