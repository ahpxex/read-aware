//! What only iPhone and iPad offer: Sign in with Apple, a website's sign-in
//! in the system's sheet, and the App Store's subscriptions. The native half
//! is `AppleServices.swift`; this side turns its JSON answers into typed
//! results. A command answers `None` when the reader closed the sheet, which is
//! no failure.
//!
//! The App Store's transactions go to the relay exactly as it signed them: the
//! relay checks the signature, the app never decides who has a plan. Off iOS
//! every command answers `ui/unavailable`; the webview does not call them there.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::error::CommandError;

/// Emitted when the App Store brings a transaction while the app runs.
#[cfg(target_os = "ios")]
const TRANSACTIONS_CHANGED: &str = "app-store-transactions-changed";

/// What Sign in with Apple hands over for the relay to verify.
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AppleCredential {
    identity_token: String,
    authorization_code: String,
}

/// A subscription as this reader's storefront sells it.
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AppStoreProduct {
    id: String,
    /// Localized, in the storefront's currency.
    display_price: String,
}

/// A transaction in the App Store's signed form (JWS).
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AppStoreTransaction {
    id: String,
    signed: String,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", tag = "state")]
pub enum AppStorePurchase {
    Purchased {
        transaction: AppStoreTransaction,
    },
    /// Waits for someone else (Ask to Buy); it arrives later as a transaction.
    Pending,
}

/// `{"ok":…}`, `{"cancelled":true}` or `{"error":{…}}`.
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
fn parse_answer<T: serde::de::DeserializeOwned>(text: &str) -> Result<Option<T>, CommandError> {
    #[derive(Deserialize)]
    struct Failure {
        code: String,
        message: String,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "lowercase")]
    enum Answer<T> {
        Ok(T),
        Cancelled(#[allow(dead_code)] bool),
        Error(Failure),
    }
    match serde_json::from_str::<Answer<T>>(text) {
        Ok(Answer::Ok(value)) => Ok(Some(value)),
        Ok(Answer::Cancelled(_)) => Ok(None),
        // The codes AppleServices.swift names, spelled out so each is known here.
        Ok(Answer::Error(failure)) => Err(match failure.code.as_str() {
            "app-store/unavailable" => CommandError::new("app-store/unavailable", failure.message),
            "app-store/purchase-failed" => {
                CommandError::new("app-store/purchase-failed", failure.message)
            }
            "sign-in/sheet-failed" => CommandError::new("sign-in/sheet-failed", failure.message),
            _ => CommandError::internal(failure.message),
        }),
        Err(error) => Err(CommandError::internal(format!(
            "unreadable answer from the Apple bridge: {error}"
        ))),
    }
}

#[cfg(target_os = "ios")]
mod bridge {
    use std::collections::HashMap;
    use std::ffi::{c_char, CStr, CString};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{LazyLock, Mutex, OnceLock};

    use tauri::{AppHandle, Emitter};

    use crate::error::CommandError;

    type Answered = extern "C" fn(u64, *const c_char);
    type Changed = extern "C" fn();

    struct Bridge {
        request: extern "C" fn(u64, *const c_char, *const c_char, Answered),
        watch: extern "C" fn(Changed),
    }

    static BRIDGE: OnceLock<Bridge> = OnceLock::new();
    static NEXT_ID: AtomicU64 = AtomicU64::new(1);
    static PENDING: LazyLock<Mutex<HashMap<u64, tokio::sync::oneshot::Sender<String>>>> =
        LazyLock::new(|| Mutex::new(HashMap::new()));
    static APP: OnceLock<AppHandle> = OnceLock::new();

    #[no_mangle]
    pub extern "C" fn ra_register_apple_services(
        request: extern "C" fn(u64, *const c_char, *const c_char, Answered),
        watch: extern "C" fn(Changed),
    ) {
        let _ = BRIDGE.set(Bridge { request, watch });
    }

    extern "C" fn answered(id: u64, answer: *const c_char) {
        // SAFETY: Swift passes a NUL-terminated string that outlives the call.
        let answer = unsafe { CStr::from_ptr(answer) }
            .to_string_lossy()
            .into_owned();
        if let Ok(mut pending) = PENDING.lock() {
            if let Some(sender) = pending.remove(&id) {
                // The page that asked may be gone; then nobody needs the answer.
                let _ = sender.send(answer);
            }
        }
    }

    extern "C" fn changed() {
        if let Some(app) = APP.get() {
            if let Err(error) = app.emit(super::TRANSACTIONS_CHANGED, ()) {
                log::warn!("the App Store's news did not reach the page: {error}");
            }
        }
    }

    pub fn watch_transactions(app: &AppHandle) {
        let _ = APP.set(app.clone());
        match BRIDGE.get() {
            Some(bridge) => (bridge.watch)(changed),
            None => log::error!("AppleServicesBridge was not registered"),
        }
    }

    pub async fn request<T: serde::de::DeserializeOwned>(
        method: &str,
        arguments: serde_json::Value,
    ) -> Result<Option<T>, CommandError> {
        let bridge = BRIDGE
            .get()
            .ok_or_else(|| CommandError::internal("AppleServicesBridge was not registered"))?;
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = tokio::sync::oneshot::channel();
        PENDING.lock()?.insert(id, sender);
        {
            let c_string = |text: &str| {
                CString::new(text).map_err(|error| CommandError::internal(error.to_string()))
            };
            let method = c_string(method)?;
            let arguments = c_string(&arguments.to_string())?;
            // Swift copies both before it returns.
            (bridge.request)(id, method.as_ptr(), arguments.as_ptr(), answered);
        }
        let answer = receiver
            .await
            .map_err(|_| CommandError::internal("the Apple bridge dropped a request"))?;
        super::parse_answer(&answer)
    }
}

/// Start listening to the App Store; from setup, so nothing it brings is missed.
#[cfg(target_os = "ios")]
pub fn watch_transactions(app: &tauri::AppHandle) {
    bridge::watch_transactions(app);
}

#[cfg(target_os = "ios")]
use bridge::request;

#[cfg(not(target_os = "ios"))]
async fn request<T: serde::de::DeserializeOwned>(
    method: &str,
    _arguments: serde_json::Value,
) -> Result<Option<T>, CommandError> {
    Err(CommandError::new(
        "ui/unavailable",
        format!("{method} needs iPhone or iPad"),
    ))
}

/// The system's Sign in with Apple sheet. `nonce_hash` (SHA-256, hex) comes
/// back inside the identity token, tying it to this request.
#[crate::ipc::contract]
#[tauri::command]
pub async fn apple_sign_in(nonce_hash: String) -> Result<Option<AppleCredential>, CommandError> {
    request(
        "appleSignIn",
        serde_json::json!({ "nonceHash": nonce_hash }),
    )
    .await
}

/// Open a sign-in page in the system's sheet; answers the `callback_scheme`
/// link the page ends in.
#[crate::ipc::contract]
#[tauri::command]
pub async fn web_sign_in(
    url: String,
    callback_scheme: String,
) -> Result<Option<String>, CommandError> {
    request(
        "webSignIn",
        serde_json::json!({ "url": url, "callbackScheme": callback_scheme }),
    )
    .await
}

/// The plans this storefront sells; one it does not sell is left out.
#[crate::ipc::contract]
#[tauri::command]
pub async fn app_store_products(
    product_ids: Vec<String>,
) -> Result<Vec<AppStoreProduct>, CommandError> {
    Ok(
        request("products", serde_json::json!({ "productIds": product_ids }))
            .await?
            .unwrap_or_default(),
    )
}

/// Buy a subscription for the ReadAware account `account_id`, which the App
/// Store writes into the transaction it signs.
#[crate::ipc::contract]
#[tauri::command]
pub async fn app_store_purchase(
    product_id: String,
    account_id: String,
) -> Result<Option<AppStorePurchase>, CommandError> {
    request(
        "purchase",
        serde_json::json!({ "productId": product_id, "accountId": account_id }),
    )
    .await
}

/// The subscriptions in force and the transactions not finished yet.
#[crate::ipc::contract]
#[tauri::command]
pub async fn app_store_transactions() -> Result<Vec<AppStoreTransaction>, CommandError> {
    Ok(request("transactions", serde_json::json!({}))
        .await?
        .unwrap_or_default())
}

/// Tell the App Store these transactions were delivered: it stops repeating them.
#[crate::ipc::contract]
#[tauri::command]
pub async fn app_store_finish(transaction_ids: Vec<String>) -> Result<(), CommandError> {
    request::<bool>(
        "finish",
        serde_json::json!({ "transactionIds": transaction_ids }),
    )
    .await
    .map(|_| ())
}

/// Ask the App Store again for this Apple account's purchases, which may ask
/// for its password. False when the reader called it off.
#[crate::ipc::contract]
#[tauri::command]
pub async fn app_store_restore() -> Result<bool, CommandError> {
    Ok(request::<bool>("restore", serde_json::json!({}))
        .await?
        .is_some())
}

/// The App Store's own page for changing or cancelling the subscription;
/// answers once it is closed.
#[crate::ipc::contract]
#[tauri::command]
pub async fn app_store_manage_subscriptions() -> Result<(), CommandError> {
    request::<bool>("manage", serde_json::json!({}))
        .await
        .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_answer_is_a_value_a_closed_sheet_or_a_coded_failure() {
        let bought: Option<AppStorePurchase> = parse_answer(
            r#"{"ok":{"state":"purchased","transaction":{"id":"7","signed":"a.b.c"}}}"#,
        )
        .unwrap();
        assert!(matches!(
            bought,
            Some(AppStorePurchase::Purchased { transaction }) if transaction.id == "7"
        ));
        let waiting: Option<AppStorePurchase> =
            parse_answer(r#"{"ok":{"state":"pending"}}"#).unwrap();
        assert!(matches!(waiting, Some(AppStorePurchase::Pending)));
        assert!(parse_answer::<bool>(r#"{"cancelled":true}"#)
            .unwrap()
            .is_none());
        let code = |text: &str| parse_answer::<bool>(text).unwrap_err().code;
        assert_eq!(
            code(r#"{"error":{"code":"app-store/unavailable","message":"offline"}}"#),
            "app-store/unavailable"
        );
        assert_eq!(
            code(r#"{"error":{"code":"made-up","message":"?"}}"#),
            "internal"
        );
        assert_eq!(code("nonsense"), "internal");
    }
}
