-- App Store subscriptions (src/app-store.ts). One row per subscription the App
-- Store signed for, bound to the ReadAware account that bought it. They sit
-- beside the account's own tier (Stripe or the operator) instead of writing it,
-- so an ending on one side never takes away what the other still grants; the
-- plan in force is the better of the two (src/ports.ts resolvePlan).
--
-- A row outlives its account (`account_id` NULL): the App Store keeps billing
-- until the reader cancels, and a new account may claim the subscription. What
-- is known of it, a refund above all, must not be forgotten in between. The row
-- then names nobody.
--
-- `purchased_at_ms` and `signed_at_ms` order what arrives: a notification can
-- come late or twice, and a device can hand in an older copy.
CREATE TABLE IF NOT EXISTS app_store_subscriptions (
  environment             TEXT NOT NULL,
  original_transaction_id TEXT NOT NULL,
  account_id              TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  tier                    TEXT NOT NULL,
  expires_at_ms           INTEGER NOT NULL,
  revoked                 INTEGER NOT NULL DEFAULT 0,
  purchased_at_ms         INTEGER NOT NULL,
  signed_at_ms            INTEGER NOT NULL,
  PRIMARY KEY (environment, original_transaction_id)
);
CREATE INDEX IF NOT EXISTS ix_app_store_subscriptions_account ON app_store_subscriptions (account_id);

-- Built-in AI spent on an App Store plan, per subscription and UTC month: the
-- counterpart of ai_usage (0007), whose rows go with their account.
CREATE TABLE IF NOT EXISTS app_store_ai_usage (
  subscription TEXT NOT NULL, -- '<environment>/<original transaction id>'
  month        TEXT NOT NULL, -- 'YYYY-MM' (UTC)
  micro_usd    INTEGER NOT NULL DEFAULT 0,
  requests     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (subscription, month)
);

-- Sign in with Apple grants (src/apple-identity.ts). Apple requires an app to
-- revoke them when the account is deleted, which takes the refresh token. Keyed
-- by email like the accounts, because the grant exists before the first
-- sign-in creates one, and by the client that asked (the app or the website).
CREATE TABLE IF NOT EXISTS apple_grants (
  email         TEXT NOT NULL,
  client_id     TEXT NOT NULL,
  refresh_token TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (email, client_id)
);
