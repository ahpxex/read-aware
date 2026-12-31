//! The folders the reader handed to a plugin: which plugin may keep files in
//! which folder of this device, until the reader takes the folder back or
//! uninstalls the plugin.
//!
//! Only the record lives here. A folder belongs to this device, so the record
//! is neither an event nor synced, and a backup neither carries it nor brings
//! one back (`backup_row_policy`). `location` is what the platform reopens the
//! folder by: its path, an Android document tree or an iOS bookmark. The
//! webview never reads or names one; the desktop shell opens the folder and
//! enforces what a plugin may do in it (`apps/desktop/src-tauri/src/plugin_folders`).

use crate::error::CommandError;
use rusqlite::{params, Connection, OptionalExtension, Row};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PluginFolder {
    pub id: String,
    pub plugin_id: String,
    /// The folder's own name, as its plugin and the reader see it.
    pub name: String,
    pub location: String,
    /// Where it is, in the reader's words; none where the platform hides it.
    pub shown_path: Option<String>,
    pub created_at: String,
}

const COLUMNS: &str = "id, plugin_id, name, location, shown_path, created_at";

fn read(row: &Row<'_>) -> rusqlite::Result<PluginFolder> {
    Ok(PluginFolder {
        id: row.get(0)?,
        plugin_id: row.get(1)?,
        name: row.get(2)?,
        location: row.get(3)?,
        shown_path: row.get(4)?,
        created_at: row.get(5)?,
    })
}

/// A plugin's folders, in the order they were handed over.
pub fn plugin_folders(
    conn: &Connection,
    plugin_id: &str,
) -> Result<Vec<PluginFolder>, CommandError> {
    let mut statement = conn.prepare_cached(&format!(
        "SELECT {COLUMNS} FROM plugin_folders WHERE plugin_id = ?1 ORDER BY created_at, id"
    ))?;
    let folders = statement
        .query_map([plugin_id], read)?
        .collect::<Result<_, _>>()?;
    Ok(folders)
}

/// One folder, if it is this plugin's.
pub fn plugin_folder(
    conn: &Connection,
    plugin_id: &str,
    id: &str,
) -> Result<Option<PluginFolder>, CommandError> {
    Ok(conn
        .prepare_cached(&format!(
            "SELECT {COLUMNS} FROM plugin_folders WHERE plugin_id = ?1 AND id = ?2"
        ))?
        .query_row([plugin_id, id], read)
        .optional()?)
}

/// Records a folder. One with the id of a folder the plugin has takes its
/// place: the reader showed where it is now.
pub fn put_plugin_folder(conn: &Connection, folder: &PluginFolder) -> Result<(), CommandError> {
    conn.execute(
        "INSERT INTO plugin_folders (id, plugin_id, name, location, shown_path, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(id) DO UPDATE SET
            name = excluded.name, location = excluded.location, shown_path = excluded.shown_path
          WHERE plugin_id = excluded.plugin_id",
        params![
            folder.id,
            folder.plugin_id,
            folder.name,
            folder.location,
            folder.shown_path,
            folder.created_at
        ],
    )?;
    Ok(())
}

/// Takes a folder back; its files stay. Answers whether the plugin had it.
pub fn forget_plugin_folder(
    conn: &Connection,
    plugin_id: &str,
    id: &str,
) -> Result<bool, CommandError> {
    Ok(conn.execute(
        "DELETE FROM plugin_folders WHERE plugin_id = ?1 AND id = ?2",
        [plugin_id, id],
    )? > 0)
}

/// Whether any plugin still has the folder at `location`.
pub fn plugin_folder_in_use(conn: &Connection, location: &str) -> Result<bool, CommandError> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM plugin_folders WHERE location = ?1)",
        [location],
        |row| row.get(0),
    )?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(id: &str, plugin: &str, location: &str) -> PluginFolder {
        PluginFolder {
            id: id.into(),
            plugin_id: plugin.into(),
            name: location.rsplit('/').next().unwrap().into(),
            location: location.into(),
            shown_path: Some(location.into()),
            created_at: format!("2027-01-01T00:00:0{}Z", id.len()),
        }
    }

    fn store() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::storage::apply_connection_pragmas(&conn).unwrap();
        crate::storage::register_sql_functions(&conn).unwrap();
        crate::storage::run_migrations(&mut conn).unwrap();
        conn
    }

    #[test]
    fn a_folder_belongs_to_the_plugin_it_was_handed_to() {
        let conn = store();
        put_plugin_folder(&conn, &folder("a", "notes", "/home/vault")).unwrap();
        put_plugin_folder(&conn, &folder("bb", "notes", "/home/other")).unwrap();
        put_plugin_folder(&conn, &folder("ccc", "export", "/home/vault")).unwrap();
        let ids = |plugin: &str| {
            plugin_folders(&conn, plugin)
                .unwrap()
                .into_iter()
                .map(|folder| folder.id)
                .collect::<Vec<_>>()
        };
        assert_eq!(ids("notes"), ["a", "bb"]);
        assert_eq!(ids("export"), ["ccc"]);
        assert!(plugin_folder(&conn, "export", "a").unwrap().is_none());
        assert!(!forget_plugin_folder(&conn, "export", "a").unwrap());
        assert!(forget_plugin_folder(&conn, "notes", "a").unwrap());
        assert_eq!(ids("notes"), ["bb"]);
        assert!(plugin_folder_in_use(&conn, "/home/vault").unwrap());
        assert!(forget_plugin_folder(&conn, "export", "ccc").unwrap());
        assert!(!plugin_folder_in_use(&conn, "/home/vault").unwrap());
    }

    #[test]
    fn a_moved_folder_keeps_its_id_and_another_plugin_cannot_take_it() {
        let conn = store();
        put_plugin_folder(&conn, &folder("a", "notes", "/home/vault")).unwrap();
        put_plugin_folder(&conn, &folder("a", "notes", "/disk/vault")).unwrap();
        put_plugin_folder(&conn, &folder("a", "thief", "/etc")).unwrap();
        let kept = plugin_folder(&conn, "notes", "a").unwrap().unwrap();
        assert_eq!(kept.location, "/disk/vault");
        assert!(plugin_folders(&conn, "thief").unwrap().is_empty());
    }

    #[test]
    fn uninstalling_a_plugin_takes_its_folders_back() {
        let mut conn = store();
        put_plugin_folder(&conn, &folder("a", "notes", "/home/vault")).unwrap();
        put_plugin_folder(&conn, &folder("bb", "export", "/home/vault")).unwrap();
        // A plugin whose files are gone but whose folder is still held is offered for removal again.
        assert_eq!(
            crate::storage::plugin_data_owners(&conn).unwrap(),
            ["export", "notes"]
        );
        let tx = conn.transaction().unwrap();
        crate::storage::clear_plugin_data(&tx, "notes").unwrap();
        tx.commit().unwrap();
        assert!(plugin_folders(&conn, "notes").unwrap().is_empty());
        assert_eq!(plugin_folders(&conn, "export").unwrap().len(), 1);
    }
}
