/**
 * Whether this build may surface external purchase links (the landing's
 * Stripe checkout, the billing portal).
 *
 * Apple's guideline 3.1.1 forbids steering users to purchases outside the
 * App Store — except on the United States storefront, where the 2025
 * Epic v. Apple injunction legalized external purchase links. So iOS asks
 * the signed-in App Store account's storefront (`storefront.rs`) and only
 * the US answer unlocks the purchase surfaces; every other platform sells
 * freely. No account / unknown storefront counts as "not US": showing a
 * forbidden button risks the whole release, hiding one loses a sale.
 */
import { isIOS, isTauri } from "./environment";
import { invoke } from "./ipc";
import { createLogger } from "./logger";
import { rememberedRead } from "./remembered-read";

const log = createLogger("purchase-gate");

/**
 * A gate over `lookup`, the signed-in account's storefront code. The
 * storefront does not change mid-session, so its answer is read once per
 * launch. A lookup that fails hides the purchase surfaces for that ask — the
 * safe side while the answer is unknown — but is not remembered: the bridge
 * dropping one call says nothing about the account, and a remembered failure
 * would hide the plans from a US reader for the rest of the session.
 */
export function createExternalPurchaseGate(lookup: () => Promise<string | null>): () => Promise<boolean> {
  const storefront = rememberedRead(lookup);
  return () => {
    if (!isTauri() || !isIOS()) return Promise.resolve(true);
    return storefront().then(
      (code) => code?.toUpperCase() === "USA",
      (error: unknown) => {
        log.warn("storefront lookup failed; hiding purchase surfaces until it is asked again", error);
        return false;
      },
    );
  };
}

export const externalPurchaseAllowed = createExternalPurchaseGate(() => invoke<string | null>("app_store_storefront"));
