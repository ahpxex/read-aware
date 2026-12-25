/**
 * The App Store's subscriptions (src-tauri `apple_services.rs`), for iPhone
 * and iPad only: `purchaseChannel()` says whether they exist here. Prices come
 * from the reader's storefront. A transaction is passed on exactly as the App
 * Store signed it; the relay checks it and decides the plan.
 */
import { listen } from "@tauri-apps/api/event";
import { APP_STORE_PRODUCTS, type BillingPlanId } from "@read-aware/core";
import { invoke } from "./ipc";

const TRANSACTIONS_CHANGED = "app-store-transactions-changed";

/** `signed` is the App Store's JWS. */
export type AppStoreTransaction = { id: string; signed: string };

export type AppStorePurchase =
  | { state: "purchased"; transaction: AppStoreTransaction }
  /** Someone else approves it first (Ask to Buy); it arrives later as a transaction. */
  | { state: "pending" };

/** What each plan costs a month here, as the App Store writes it. A plan it does not sell here is absent. */
export async function appStorePlanPrices(): Promise<Partial<Record<BillingPlanId, string>>> {
  const products = await invoke<Array<{ id: string; displayPrice: string }>>("app_store_products", {
    productIds: Object.values(APP_STORE_PRODUCTS),
  });
  const prices: Partial<Record<BillingPlanId, string>> = {};
  for (const [plan, productId] of Object.entries(APP_STORE_PRODUCTS) as Array<[BillingPlanId, string]>) {
    const product = products.find(({ id }) => id === productId);
    if (product) prices[plan] = product.displayPrice;
  }
  return prices;
}

/** Buy `plan` for the ReadAware account `accountId`. Null when the reader closed the sheet. */
export const purchaseAppStorePlan = (plan: BillingPlanId, accountId: string) =>
  invoke<AppStorePurchase | null>("app_store_purchase", { productId: APP_STORE_PRODUCTS[plan], accountId });

/** The subscriptions in force and everything not finished yet. */
export const appStoreTransactions = () => invoke<AppStoreTransaction[]>("app_store_transactions");

/** The relay has these: the App Store stops repeating them. */
export const finishAppStoreTransactions = (transactionIds: string[]) =>
  invoke<void>("app_store_finish", { transactionIds });

/** Ask the App Store again for this Apple Account's purchases. False when the reader called it off. */
export const restoreAppStorePurchases = () => invoke<boolean>("app_store_restore");

/** The App Store's own page for changing or cancelling the subscription; resolves once it is closed. */
export const manageAppStoreSubscriptions = () => invoke<void>("app_store_manage_subscriptions");

/** A renewal, a refund, or a purchase someone approved arrived while the app runs. */
export const onAppStoreTransactions = (handler: () => void) => listen(TRANSACTIONS_CHANGED, handler);
