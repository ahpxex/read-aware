/**
 * The relay's view of the connected account — email, tier, and usage against
 * that tier's quotas. The local store only keeps the opaque account id
 * (identity lives on the relay), so the human-readable line in Data & Sync is
 * fetched on mount and when a quota block starts or clears. A user returning
 * from an upgrade can still have the same settings panel open.
 */
import { useEffect, useState } from "react";
import { createLogger } from "../../../platform/logger";
import type { SyncTier, SyncTierLimits } from "@read-aware/core";
import { isTauri } from "../../../platform/environment";
import { syncRelayClient } from "../../../platform/sync/sync-scheduler";

export type SyncAccountInfo = {
  email: string;
  blobBytesUsed: number;
  eventsUsed: number;
  aiCreditsUsed: number;
  tier: SyncTier;
  hasBilling: boolean;
  limits: SyncTierLimits;
};

const log = createLogger("sync");

export function useSyncAccountInfo(connected: boolean, quotaBlocked = false): SyncAccountInfo | null {
  const [info, setInfo] = useState<SyncAccountInfo | null>(null);

  useEffect(() => {
    if (!connected || !isTauri()) {
      setInfo(null);
      return;
    }
    let cancelled = false;
    void syncRelayClient()
      .account()
      .then((account) => {
        if (!cancelled) {
          setInfo({
            email: account.email,
            blobBytesUsed: account.blobBytesUsed,
            eventsUsed: account.eventsUsed,
            aiCreditsUsed: account.aiCreditsUsed,
            tier: account.tier,
            hasBilling: account.hasBilling ?? false,
            limits: account.limits,
          });
        }
      })
      .catch((error) => {
        // Offline or expired session: the panel falls back to the account id,
        // but leave a trace so "quota numbers never load" is diagnosable.
        log.warn("sync account info fetch failed", error);
      });
    return () => {
      cancelled = true;
    };
  }, [connected, quotaBlocked]);

  return info;
}
