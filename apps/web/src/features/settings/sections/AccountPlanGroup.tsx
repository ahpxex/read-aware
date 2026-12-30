/**
 * Plan & usage on the Account page, as pure presentation: how full the
 * account's space for book files is (`AccountStorageMeter`, under the page's
 * first sentence), the plan it holds, its built-in AI this month when the plan
 * has some, and — for a plan that can grow — what the next
 * one adds and its price, with one button that starts checkout for it (or the
 * subscription portal for an account that already pays).
 *
 * A full library replaces the comparison with the offer that answers it,
 * worded as a state rather than an error: reading, notes and downloads keep
 * working and new books wait on this device. Synced reading data has a
 * fair-use ceiling of its own, which the page mentions only once it is close;
 * full, its offer is more room for reading data, never book storage. Staff
 * accounts are never offered a plan; a plan this device cannot change (the
 * website's on an iPhone) keeps the facts and drops the price and buttons.
 */
import type { BillingPlanId } from "@read-aware/core";
import { Button, Plate, Progress, SettingsGroup, SettingsRow } from "@read-aware/ui";
import { formatBytes, formatNumber, useTranslation } from "@/i18n";
import type { PurchaseChannel } from "@/platform/purchase-channel";
import { PlanOffer } from "../components/PlanOffer";
import type { SyncAccountInfo } from "../hooks/useSyncAccountInfo";
import {
  aiCreditsMeter,
  managesSubscription,
  planOffer,
  recordsMeter,
  usageMeter,
  type QuotaBlock,
  type UsageMeter,
} from "../lib/plan-value";

type AccountPlanGroupProps = {
  account: SyncAccountInfo;
  /** The ceiling the relay is refusing uploads against, whatever the numbers say yet. */
  quotaBlock: QuotaBlock;
  /** Who sells the plans on this device. */
  purchaseChannel: PurchaseChannel;
  /** A billing hand-off is running. */
  purchaseBusy: boolean;
  onCheckout: (plan: BillingPlanId) => void;
  onOpenPortal: () => void;
};

export function AccountPlanGroup({
  account,
  quotaBlock,
  purchaseChannel,
  purchaseBusy,
  onCheckout,
  onOpenPortal,
}: AccountPlanGroupProps) {
  const { t } = useTranslation("settings");
  const planName = t(`dataSync.tier.${account.tier}`);
  const storage = usageMeter(account.blobBytesUsed, account.limits.maxAccountBlobBytes);
  const storageFull = quotaBlock === "files" || storage.level === "full";
  const records = recordsMeter(account.limits, account.recordBytesUsed, quotaBlock === "records");
  const recordsFull = records?.level === "full";
  const ai = aiCreditsMeter(account.limits, account.aiCreditsUsed);
  const manage = managesSubscription(account, purchaseChannel);
  // One offer at a time, for the limit the reader actually hit.
  const offerKind = storageFull ? "storage-full" : recordsFull ? "records-full" : "next-plan";
  const offer = planOffer({ kind: offerKind }, account, purchaseChannel);
  const fullNote = storageFull
    ? t("dataSync.offer.storageFull")
    : recordsFull
      ? t("dataSync.offer.recordsFull")
      : undefined;

  const planDescription =
    account.tier === "staff"
      ? t("dataSync.plan.staff")
      : account.tier === "free"
        ? t("dataSync.plan.free")
        : account.planSource === "app-store"
          ? t("dataSync.plan.appStore")
          : account.hasBilling
            ? t("dataSync.plan.subscribed")
            : t("dataSync.plan.granted");

  return (
    <SettingsGroup title={t("dataSync.plan.title")}>
      <SettingsRow
        title={t("dataSync.plan.name", { plan: planName })}
        description={planDescription}
        control={
          manage ? (
            <Button size="xs" variant="outline" disabled={purchaseBusy} onClick={onOpenPortal}>
              {t("dataSync.billing.manage")}
            </Button>
          ) : undefined
        }
      />
      {records && (
        <MeterRow
          title={t("dataSync.plan.records.title")}
          meter={records}
          full={recordsFull}
          describe={(used, limit) =>
            t(`dataSync.plan.records.${recordsFull ? "full" : "near"}`, {
              used: formatBytes(used),
              limit: formatBytes(limit ?? 0),
            })
          }
        />
      )}
      {ai && (
        <MeterRow
          title={t("dataSync.plan.ai.title")}
          meter={ai}
          full={ai.level === "full"}
          describe={(used, limit) =>
            limit === null
              ? t("dataSync.plan.ai.unlimited", { count: used })
              : t(`dataSync.plan.ai.${ai.level}`, { used: formatNumber(used), count: limit })
          }
        />
      )}
      {offer ? (
        <PlanOffer
          layout="row"
          offer={offer}
          lead={fullNote}
          busy={purchaseBusy}
          onCheckout={onCheckout}
          onOpenPortal={onOpenPortal}
        />
      ) : (
        // The top of the ladder, or staff: no plan to offer, but a full
        // ceiling still says what keeps working.
        fullNote && (
          <Plate.Block>
            <p role="note" className="font-sans text-caption text-fg-muted pointer-coarse:text-label">
              {fullNote}
            </p>
          </Plate.Block>
        )
      )}
    </SettingsGroup>
  );
}

/** How full the account's space for book files is: its bar, and the numbers under it. */
export function AccountStorageMeter({ account, quotaBlock }: { account: SyncAccountInfo; quotaBlock: QuotaBlock }) {
  const { t } = useTranslation("settings");
  const { used, limit, level } = usageMeter(account.blobBytesUsed, account.limits.maxAccountBlobBytes);
  const full = quotaBlock === "files" || level === "full";
  const title = t("dataSync.plan.storage.title");
  return (
    <div className="mt-4 max-w-md">
      {limit !== null && (
        <Progress value={full ? Math.max(limit, 1) : used} max={Math.max(limit, 1)} size="sm" ariaLabel={title} />
      )}
      <p className="mt-1.5 flex flex-wrap justify-between gap-x-4 font-sans text-caption text-fg-subtle tabular-nums">
        <span>{title}</span>
        <span>
          {limit === null
            ? t("dataSync.plan.storage.used", { used: formatBytes(used) })
            : t(`dataSync.plan.storage.${full ? "full" : level}`, {
                used: formatBytes(used),
                limit: formatBytes(limit),
              })}
        </span>
      </p>
    </div>
  );
}

type MeterRowProps = {
  title: string;
  meter: UsageMeter;
  /** Reached the limit, or refused for it: the line says so first. */
  full: boolean;
  describe: (used: number, limit: number | null) => string;
};

/** One usage line with its bar. A limitless meter is the line alone. */
function MeterRow({ title, meter, full, describe }: MeterRowProps) {
  return (
    <SettingsRow
      title={title}
      description={describe(meter.used, meter.limit)}
      detail={
        meter.limit !== null && (
          <Progress
            value={full ? Math.max(meter.limit, 1) : meter.used}
            max={Math.max(meter.limit, 1)}
            size="sm"
            ariaLabel={title}
          />
        )
      }
    />
  );
}
