/**
 * Who sells the paid plans on this device. On iPhone and iPad only the App
 * Store may (guideline 3.1.1), on every storefront: no website checkout, no
 * billing portal, no price from elsewhere. Every other platform buys on the
 * website, through Stripe.
 *
 * A plan belongs to the ReadAware account, so one bought through either works
 * on every device; it is changed and cancelled where it was bought
 * (`AccountResponse.planSource`).
 */
import { isIOS, isTauri } from "./environment";

export type PurchaseChannel = "web" | "app-store";

export function purchaseChannel(): PurchaseChannel {
  return isTauri() && isIOS() ? "app-store" : "web";
}
