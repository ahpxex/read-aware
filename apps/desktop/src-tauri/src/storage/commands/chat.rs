//! IPC commands over `read_aware_store::storage::chat`.
use crate::error::CommandError;
use crate::storage::*;

#[crate::ipc::contract]
#[tauri::command]
pub async fn ai_chat_load(
    conversation_id: String,
    app: tauri::AppHandle,
) -> Result<Vec<AiMessage>, CommandError> {
    crate::storage::blocking("ai_chat_load", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let conn = db.0.lock()?;
        ai_chat_load_inner(&conn, &conversation_id)
    })
    .await
}

#[crate::ipc::contract]
#[tauri::command]
pub async fn ai_chat_load_all(app: tauri::AppHandle) -> Result<Vec<AiMessage>, CommandError> {
    crate::storage::blocking("ai_chat_load_all", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let conn = db.0.lock()?;
        ai_chat_load_all_inner(&conn)
    })
    .await
}

/// LEGACY MIGRATION ONLY — the one-time import of pre-SQLite transcripts from
/// the app_kv JSON blob (`importKvConversationsIntoSqlite` in
/// apps/web/src/platform/desktop-import.ts). It writes projection rows the log
/// never described; genesis reconciliation (`event-genesis.ts`) then appends
/// their creation events. Live saves use `ai_chat_commit`, which never writes
/// an event-owned column itself.
///
/// It upserts only the rows it was handed and deletes nothing it doesn't know
/// (peer rows merged through sync survive), except stale error stubs, which
/// are device-local presentation no event describes.
#[crate::ipc::contract]
#[tauri::command]
pub async fn ai_chat_replace(
    conversation_id: String,
    messages: Vec<AiMessage>,
    app: tauri::AppHandle,
) -> Result<(), CommandError> {
    crate::storage::blocking("ai_chat_replace", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let mut conn = db.0.lock()?;
        ai_chat_replace_inner(&mut conn, &conversation_id, &messages)
    })
    .await
}

/// Save one conversation: append + apply its events AND write the
/// presentation-only state in ONE transaction, so the projection can never
/// hold presentation that disagrees with the log.
///
/// Column ownership is strict:
/// - Event-owned columns (role, content, created_at, attachments_json, which
///   rows exist, the conversation's cleared_at) are written only by
///   `apply_event`, through `commit_events_in_transaction`.
/// - For event-backed rows this command writes only `parts_json` and `seq`,
///   and only on rows that still exist — a message a peer removed through
///   sync is not resurrected.
/// - Error stubs (`error IS NOT NULL`) are device-local rows no event
///   describes (`DIFF_SPECS` excludes them): stale ones are swept and the
///   current ones re-inserted whole. A stub never overwrites an event-backed
///   row with the same id.
/// - `ai_conversations.updated_at` is bumped (device-local activity order).
#[crate::ipc::contract]
#[tauri::command]
pub async fn ai_chat_commit(
    conversation_id: String,
    events: Vec<EventRow>,
    presentation: Vec<AiMessagePresentation>,
    error_stubs: Vec<AiMessage>,
    app: tauri::AppHandle,
) -> Result<CommitReport, CommandError> {
    crate::storage::blocking("ai_chat_commit", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let mut conn = db.0.lock()?;
        ai_chat_commit_inner(
            &mut conn,
            &conversation_id,
            &events,
            &presentation,
            &error_stubs,
        )
    })
    .await
}

/// Put back what a delete took out of a conversation: its messages, and the
/// marks and title that went with them, as events, with the presentation of
/// the transcript that leaves. Column ownership is `ai_chat_commit`'s. A
/// thread that comes back whole keeps its place in the list (`updated_at`).
#[crate::ipc::contract]
#[tauri::command]
pub async fn ai_chat_restore(
    conversation_id: String,
    events: Vec<EventRow>,
    presentation: Vec<AiMessagePresentation>,
    error_stubs: Vec<AiMessage>,
    updated_at: Option<String>,
    app: tauri::AppHandle,
) -> Result<CommitReport, CommandError> {
    crate::storage::blocking("ai_chat_restore", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let mut conn = db.0.lock()?;
        ai_chat_restore_inner(
            &mut conn,
            &conversation_id,
            &events,
            &presentation,
            &error_stubs,
            updated_at.as_deref(),
        )
    })
    .await
}

#[crate::ipc::contract]
#[tauri::command]
pub async fn ai_chat_list(app: tauri::AppHandle) -> Result<Vec<AiChatSummary>, CommandError> {
    crate::storage::blocking("ai_chat_list", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let conn = db.0.lock()?;
        ai_chat_list_inner(&conn)
    })
    .await
}

/// The conversations in which the reader or the assistant said `query`.
#[crate::ipc::contract]
#[tauri::command]
pub async fn ai_chat_search(
    query: String,
    limit: usize,
    app: tauri::AppHandle,
) -> Result<Vec<AiChatMatch>, CommandError> {
    crate::storage::blocking("ai_chat_search", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let conn = db.0.lock()?;
        ai_chat_search_inner(&conn, &query, limit)
    })
    .await
}

/// The reader's marks on one conversation's answers.
#[crate::ipc::contract]
#[tauri::command]
pub async fn ai_chat_marks(
    conversation_id: String,
    app: tauri::AppHandle,
) -> Result<Vec<AiMessageMark>, CommandError> {
    crate::storage::blocking("ai_chat_marks", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let conn = db.0.lock()?;
        ai_chat_marks_inner(&conn, &conversation_id)
    })
    .await
}

/// Book conversations read as notes: one book's (`book_id`) or the library's.
#[crate::ipc::contract]
#[tauri::command]
pub async fn ai_chat_book_threads(
    book_id: Option<String>,
    app: tauri::AppHandle,
) -> Result<AiBookThreads, CommandError> {
    crate::storage::blocking("ai_chat_book_threads", move || {
        let db = tauri::Manager::state::<Db>(&app);
        let conn = db.0.lock()?;
        ai_chat_book_threads_inner(&conn, book_id.as_deref())
    })
    .await
}
