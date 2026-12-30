import { formatNumber, useTranslation } from "@/i18n";
import type { useSyncAccountInfo } from "./useSyncAccountInfo";

/** The reader's plan and how much of its built-in AI this month has taken; null before the account has answered. */
export function useBuiltInAIUsage(account: ReturnType<typeof useSyncAccountInfo>): string | null {
  const { t } = useTranslation("settings");
  if (!account) return null;
  const credits = account.limits?.aiMonthlyCredits;
  const plan = t("dataSync.connected.plan", { tier: t(`dataSync.tier.${account.tier ?? "free"}`) });
  const used = account.aiCreditsUsed ?? 0;
  const usage =
    credits === 0
      ? t("aiConfig.readaware.requiresPaid")
      : credits == null
        ? t("aiConfig.readaware.creditsUnlimited", { count: used })
        : t("aiConfig.readaware.credits", { used: formatNumber(used), count: credits });
  return `${plan} · ${usage}`;
}
