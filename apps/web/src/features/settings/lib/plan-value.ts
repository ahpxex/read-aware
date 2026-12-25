/**
 * What a plan is worth to the reader, as pure facts the Account page, Data &
 * Sync and AI settings render: how full a limit is, what the next plan adds
 * over the account's actual limits, which plan answers a problem the reader
 * just hit, and how that plan can be bought from here (if at all).
 *
 * Plans come from the shared catalog (`SYNC_PLANS`); the account's own limits
 * come from the relay (`AccountResponse.limits`), because a deployment may
 * resolve the free plan differently from the catalog's defaults.
 */
import {
  ERR_SYNC_QUOTA,
  ERR_SYNC_RECORD_QUOTA,
  SYNC_PLANS,
  type SyncPlan,
  type SyncPlanSource,
  type SyncTier,
  type SyncTierLimits,
} from "@read-aware/core";
import type { PurchaseChannel } from "@/platform/purchase-channel";

/** From this share of a limit on, a meter reads "almost full". */
export const NEAR_LIMIT_FRACTION = 0.85;

export type UsageLevel = "ok" | "near" | "full";

export type UsageMeter = {
  used: number;
  /** null = no limit: the meter shows usage alone. */
  limit: number | null;
  /** Share of the limit in [0, 1]; null without a limit. */
  fraction: number | null;
  level: UsageLevel;
};

/**
 * `used` against `limit`. Full is reached AT the limit, not past it: the next
 * upload, however small, would be refused. A limit of 0 is full at once.
 */
export function usageMeter(used: number, limit: number | null): UsageMeter {
  const safeUsed = Number.isFinite(used) && used > 0 ? used : 0;
  if (limit === null || !Number.isFinite(limit)) return { used: safeUsed, limit: null, fraction: null, level: "ok" };
  if (limit <= 0) return { used: safeUsed, limit: 0, fraction: 1, level: "full" };
  const fraction = Math.min(1, safeUsed / limit);
  const level: UsageLevel = safeUsed >= limit ? "full" : fraction >= NEAR_LIMIT_FRACTION ? "near" : "ok";
  return { used: safeUsed, limit, fraction, level };
}

/** The account's built-in AI this month: none (0 credits), metered, or unlimited (null). */
export function aiCreditsMeter(limits: SyncTierLimits, creditsUsed: number): UsageMeter | null {
  if (limits.aiMonthlyCredits === 0) return null;
  return usageMeter(creditsUsed, limits.aiMonthlyCredits);
}

/**
 * Which of the account's ceilings the relay is refusing uploads against:
 * its book files (the plan's storage), its reading data (a fair-use bound
 * every plan carries), or neither. From the scheduler's upload-limit code.
 */
export type QuotaBlock = "files" | "records" | null;

export function quotaBlockOf(uploadLimitCode: string | null): QuotaBlock {
  if (uploadLimitCode === ERR_SYNC_QUOTA) return "files";
  if (uploadLimitCode === ERR_SYNC_RECORD_QUOTA) return "records";
  return null;
}

/**
 * The account's synced reading data (long notes' bodies, checkpoints) against
 * its fair-use ceiling — shown only once it is close, never as a feature.
 * Null while it is comfortably below the ceiling, or there is none (a relay
 * that predates the separate ledger reports no ceiling).
 */
export function recordsMeter(limits: SyncTierLimits, recordBytesUsed: number, blocked: boolean): UsageMeter | null {
  const meter = usageMeter(recordBytesUsed, limits.maxAccountRecordBytes ?? null);
  if (meter.limit === null) return null;
  if (blocked) return { ...meter, level: "full" };
  return meter.level === "ok" ? null : meter;
}

/** One thing a plan adds, as "from → to" in the limit's own unit. */
export type PlanGain =
  | { kind: "storage"; from: number | null; to: number | null }
  | { kind: "bookSize"; from: number | null; to: number | null }
  | { kind: "aiCredits"; from: number | null; to: number | null }
  | { kind: "records"; from: number | null; to: number | null };

/** `a` is strictly more generous than `b`, where null means unlimited. */
const exceeds = (a: number | null, b: number | null): boolean => (a === null ? b !== null : b !== null && a > b);

/**
 * What `plan` adds over the account's `current` limits, in the order a reader
 * weighs them: room for the library, the largest single book, built-in AI.
 * A limit the plan does not raise is left out rather than listed as equal.
 */
export function planGains(current: SyncTierLimits, plan: SyncPlan): PlanGain[] {
  const gains: PlanGain[] = [];
  if (exceeds(plan.limits.maxAccountBlobBytes, current.maxAccountBlobBytes))
    gains.push({ kind: "storage", from: current.maxAccountBlobBytes, to: plan.limits.maxAccountBlobBytes });
  if (exceeds(plan.limits.maxBlobBytes, current.maxBlobBytes))
    gains.push({ kind: "bookSize", from: current.maxBlobBytes, to: plan.limits.maxBlobBytes });
  if (exceeds(plan.limits.aiMonthlyCredits, current.aiMonthlyCredits))
    gains.push({ kind: "aiCredits", from: current.aiMonthlyCredits, to: plan.limits.aiMonthlyCredits });
  return gains;
}

/** How an upgrade can start from this device. */
export type PurchaseRoute =
  /** A new subscription: checkout for the offered plan. */
  | "checkout"
  /** An existing subscription changes plans in the billing portal. */
  | "portal"
  /** The App Store's plans, bought and changed inside the app. */
  | "app-store";

type AccountPlanFacts = {
  tier: SyncTier;
  hasBilling: boolean;
  planSource: SyncPlanSource | null;
  limits: SyncTierLimits;
};

/**
 * Whether, and how, this account can buy a plan here. Null leaves the facts
 * without a price or a button: the plan was bought where this device cannot
 * change it (the website's on an iPhone, the App Store's anywhere else), the
 * account is staff (never sold), or a paid plan was granted without a
 * subscription, which has nothing to change.
 */
export function purchaseRoute(account: AccountPlanFacts, channel: PurchaseChannel): PurchaseRoute | null {
  if (account.tier === "staff") return null;
  if (channel === "app-store")
    return account.tier === "free" || account.planSource === "app-store" ? "app-store" : null;
  // A free account buys anew even when a past (lapsed) customer exists:
  // checkout reuses it, and the portal would have nothing left to manage.
  if (account.tier === "free") return "checkout";
  return account.hasBilling ? "portal" : null;
}

/** Whether the subscription behind the plan can be managed from here, by whoever sold it. */
export function managesSubscription(account: AccountPlanFacts, channel: PurchaseChannel): boolean {
  if (account.tier === "free" || account.tier === "staff") return false;
  // The App Store's subscription page opens on its own devices and as a web page.
  return account.planSource === "app-store" || purchaseRoute(account, channel) === "portal";
}

/** The moment that makes a plan worth mentioning. */
export type PlanOfferReason =
  /** The Account page's comparison with the next plan up. */
  | { kind: "next-plan" }
  /** The account's space for book files is full. */
  | { kind: "storage-full" }
  /** The account's synced reading data reached its fair-use ceiling. */
  | { kind: "records-full" }
  /** A book's file is larger than the plan accepts for one book. */
  | { kind: "book-too-large"; bookBytes: number | null }
  /** No key of the reader's own, and the plan has no built-in AI. */
  | { kind: "built-in-ai" };

export type PlanOffer = {
  reason: PlanOfferReason;
  plan: SyncPlan;
  gains: PlanGain[];
  route: PurchaseRoute | null;
};

const planRank = (tier: SyncTier): number => SYNC_PLANS.findIndex((plan) => plan.tier === tier);

/** Whether `plan` resolves `reason` for an account holding `current`. */
function answers(reason: PlanOfferReason, current: SyncTierLimits, plan: SyncPlan): boolean {
  switch (reason.kind) {
    case "next-plan":
      return true;
    case "storage-full":
      return exceeds(plan.limits.maxAccountBlobBytes, current.maxAccountBlobBytes);
    case "records-full":
      return exceeds(plan.limits.maxAccountRecordBytes ?? null, current.maxAccountRecordBytes ?? null);
    case "book-too-large": {
      const needed = reason.bookBytes;
      // Without the file's size, any plan taking larger books answers it.
      if (needed === null) return exceeds(plan.limits.maxBlobBytes, current.maxBlobBytes);
      return plan.limits.maxBlobBytes === null || plan.limits.maxBlobBytes >= needed;
    }
    case "built-in-ai":
      return plan.limits.aiMonthlyCredits !== 0;
  }
}

/**
 * The cheapest plan above the account's own that answers `reason`, with what
 * it adds and how it can be bought here. Null when no plan does (the top of
 * the ladder, staff, a book too large for every plan) — the surface then says
 * nothing about plans at all.
 */
export function planOffer(
  reason: PlanOfferReason,
  account: AccountPlanFacts,
  channel: PurchaseChannel,
): PlanOffer | null {
  if (account.tier === "staff") return null;
  const rank = planRank(account.tier);
  if (rank === -1) return null;
  const plan = SYNC_PLANS.slice(rank + 1).find((candidate) => answers(reason, account.limits, candidate));
  if (!plan) return null;
  // Full reading data is answered by more room for reading data alone: the
  // plan's book storage is not what that reader ran out of, so it is not
  // what the offer sells.
  const gains =
    reason.kind === "records-full"
      ? [
          {
            kind: "records" as const,
            from: account.limits.maxAccountRecordBytes ?? null,
            to: plan.limits.maxAccountRecordBytes ?? null,
          },
        ]
      : planGains(account.limits, plan);
  // A plan that adds nothing over this account's limits is no offer (a
  // deployment may grant its free plan more than the catalog's next tier).
  if (gains.length === 0) return null;
  return { reason, plan, gains, route: purchaseRoute(account, channel) };
}

/** A monthly price in the reader's locale: "$5", "5 $US", "US$20". */
export function formatPlanPrice(priceCentsMonthly: number, locale: string): string {
  const whole = priceCentsMonthly % 100 === 0;
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  }).format(priceCentsMonthly / 100);
}
