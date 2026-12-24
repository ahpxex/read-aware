//! Durable general preferences and native consumers have one publication point.
use crate::error::CommandError;
use rusqlite::{Connection, OptionalExtension};
use tauri::Manager;

pub use read_aware_store::desktop_preferences::{parse, DesktopPreferences, GENERAL_KEY};

/// Boot-time read degrades a malformed persisted blob to defaults — the
/// frontend parser does the same for its own copy — instead of refusing to
/// start over a settings value.
fn stored_file_associations(value: Option<&str>) -> bool {
    match parse(value) {
        Ok(preferences) => preferences.file_associations,
        Err(error) => {
            log::warn!("Stored desktop preferences are invalid, using defaults: {error}");
            DesktopPreferences::default().file_associations
        }
    }
}

/// Whether documents the OS hands over are taken in. Only a computer has a
/// switch for it; on a phone the reader chose ReadAware for the file each time.
fn takes_files(stored: bool) -> bool {
    cfg!(mobile) || stored
}

fn stored_general(conn: &Connection) -> Result<Option<String>, CommandError> {
    Ok(conn
        .query_row(
            "SELECT value_json FROM app_kv WHERE key = ?1",
            [GENERAL_KEY],
            |row| row.get(0),
        )
        .optional()?)
}

/// The startup preference a write replaces; an unparsable record keeps none.
#[cfg(desktop)]
fn stored_launch_at_startup(stored: Option<&str>) -> Option<bool> {
    match parse(stored) {
        Ok(preferences) => Some(preferences.launch_at_startup),
        Err(error) => {
            log::warn!("Stored desktop preferences are invalid: {error}");
            None
        }
    }
}

pub(crate) fn initialize(app: &tauri::AppHandle, conn: &Connection) -> Result<(), CommandError> {
    let stored = stored_general(conn)?;
    let enabled = takes_files(stored_file_associations(stored.as_deref()));
    let queue = app.state::<crate::external_open::ExternalOpenQueue>();
    // OS registration must not hold boot hostage: a registry/conflict failure
    // leaves our ProgID unwritten, but external opens can still arrive through
    // associations the user created themselves — publish the intake policy.
    if let Err(error) = crate::file_associations::commit(app, enabled, || queue.publish(enabled)) {
        log::error!("File association registration failed: {error}");
        if let Err(error) = queue.publish(enabled) {
            log::error!("External file intake policy could not be published: {error}");
        }
    }
    #[cfg(desktop)]
    crate::background::initialize(app, conn);
    Ok(())
}

/// Caller holds Db and passes its connection, which `persist` writes through.
/// The queue is locked only around SQLite persistence, never around a
/// potentially slow OS operation. A failed commit publishes nothing.
pub(crate) fn commit_entries<T>(
    app: &tauri::AppHandle,
    conn: &mut Connection,
    entries: &[(String, Option<String>)],
    persist: impl FnOnce(&mut Connection) -> Result<T, CommandError>,
) -> Result<T, CommandError> {
    let committed = commit_os_preferences(app, conn, entries, persist)?;
    // Shell-only consumers follow what was committed, never what was refused.
    #[cfg(desktop)]
    crate::background::after_commit(app, entries);
    Ok(committed)
}

fn commit_os_preferences<T>(
    app: &tauri::AppHandle,
    conn: &mut Connection,
    entries: &[(String, Option<String>)],
    persist: impl FnOnce(&mut Connection) -> Result<T, CommandError>,
) -> Result<T, CommandError> {
    let Some((_, value)) = entries.iter().rev().find(|(key, _)| key == GENERAL_KEY) else {
        return persist(conn);
    };
    let desired = parse(value.as_deref())?;
    #[cfg(desktop)]
    let stored = stored_launch_at_startup(stored_general(conn)?.as_deref());
    let publish = || {
        app.state::<crate::external_open::ExternalOpenQueue>()
            .commit(
                takes_files(desired.file_associations),
                value.is_none(),
                || persist(conn),
            )
    };
    #[cfg(desktop)]
    return crate::desktop_startup::commit(
        &crate::desktop_startup::NativeStartup(app),
        desired.launch_at_startup,
        stored,
        || crate::file_associations::commit(app, desired.file_associations, publish),
    );
    #[cfg(not(desktop))]
    {
        if desired.launch_at_startup {
            return Err(CommandError::new(
                "ui/unavailable",
                "Startup registration requires desktop",
            ));
        }
        if desired.keep_running_in_background {
            return Err(CommandError::new(
                "ui/unavailable",
                "Running in the background requires desktop",
            ));
        }
        publish()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_flags_have_explicit_defaults_and_reject_non_booleans() {
        let defaults = parse(None).unwrap();
        assert!(!defaults.launch_at_startup);
        assert!(defaults.file_associations);
        let flags = parse(Some(
            r#"{"launchAtStartup":true,"fileAssociations":false,"language":"en"}"#,
        ))
        .unwrap();
        assert!(flags.launch_at_startup);
        assert!(!flags.file_associations);
        for value in [
            "null",
            "[]",
            "false",
            r#"{"fileAssociations":1}"#,
            r#"{"launchAtStartup":"true"}"#,
        ] {
            assert_eq!(
                parse(Some(value)).unwrap_err().code,
                "plugin/invalid-argument"
            );
        }
    }

    #[test]
    fn malformed_stored_preferences_fall_back_to_defaults_at_boot() {
        assert!(stored_file_associations(None));
        assert!(stored_file_associations(Some("{not json")));
        assert!(stored_file_associations(Some(r#"{"fileAssociations":1}"#)));
        assert!(!stored_file_associations(Some(
            r#"{"fileAssociations":false}"#
        )));
    }
}
