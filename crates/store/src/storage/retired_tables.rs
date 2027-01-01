//! Tables of features that left: context bundles with the clock that watched
//! their sources, receipts of atomic commits, durable jobs (v35 to v88).
//!
//! Their migrations stay. A full backup an older build wrote is accepted only
//! when its schema is, text for text, what this build makes of that version
//! (`backup_preflight_schema.rs`), and only then is it brought up to date.
use crate::error::CommandError;
use rusqlite::Connection;

const CONTEXT_SOURCES: &[&str] = &[
    "user_profile",
    "entities",
    "entity_aliases",
    "entity_redirects",
    "memories",
    "books",
    "annotations",
    "chapter_digests",
    "ai_conversations",
    "ai_messages",
    "app_kv",
    "plugin_documents",
    "plugin_document_generations",
    "synced_preferences",
];

/// v36.
pub fn add_context_source_clock(conn: &Connection) -> Result<(), CommandError> {
    conn.execute_batch(
        "CREATE TABLE context_bundle_source_clock (
        id INTEGER PRIMARY KEY CHECK(id=1), generation TEXT NOT NULL,
        counter INTEGER NOT NULL CHECK(typeof(counter)='integer' AND counter>=0));",
    )?;
    for table in CONTEXT_SOURCES {
        watch_context_source(conn, table)?;
    }
    Ok(())
}

/// v36, and v87 for the table it made. The spacing is every released library's.
pub fn watch_context_source(conn: &Connection, table: &str) -> Result<(), CommandError> {
    for action in ["INSERT", "UPDATE", "DELETE"] {
        conn.execute_batch(&format!("CREATE TRIGGER IF NOT EXISTS context_source_{table}_{action} AFTER {action} ON {table}
                BEGIN INSERT INTO context_bundle_source_clock(id,generation,counter) VALUES(1,lower(hex(randomblob(16))),1)
                ON CONFLICT(id) DO UPDATE SET counter=counter+1; END;"))?;
    }
    Ok(())
}

/// v37.
pub fn watch_context_blobs(conn: &Connection) -> Result<(), CommandError> {
    for action in ["INSERT", "UPDATE", "DELETE"] {
        conn.execute_batch(&format!("CREATE TRIGGER context_source_blob_objects_{action} AFTER {action} ON blob_objects
            BEGIN INSERT INTO context_bundle_source_clock(id,generation,counter) VALUES(1,lower(hex(randomblob(16))),1)
            ON CONFLICT(id) DO UPDATE SET counter=counter+1; END;"))?;
    }
    Ok(())
}

/// v89. The triggers go with the clock: without it every write to a table
/// they watch would fail.
pub fn drop_all(conn: &Connection) -> Result<(), CommandError> {
    let triggers = conn
        .prepare(
            "SELECT name FROM sqlite_master WHERE type='trigger' AND name GLOB 'context_source_*'",
        )?
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    for trigger in triggers {
        conn.execute_batch(&format!("DROP TRIGGER \"{trigger}\";"))?;
    }
    conn.execute_batch(
        "DROP TABLE IF EXISTS context_bundle_items;
         DROP TABLE IF EXISTS context_bundles;
         DROP TABLE IF EXISTS context_bundle_source_clock;
         DROP TABLE IF EXISTS atomic_receipts;
         DROP TABLE IF EXISTS durable_jobs;",
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::{
        apply_connection_pragmas, commit_events_inner, register_sql_functions, run_migrations,
        run_migrations_up_to, verify_inner, Db, EventRow, Hlc,
    };
    use super::*;
    use serde_json::json;

    fn objects(conn: &Connection) -> Vec<(String, Option<String>)> {
        conn.prepare("SELECT name, sql FROM sqlite_master ORDER BY name")
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    }

    fn library(version: i64) -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        apply_connection_pragmas(&conn).unwrap();
        register_sql_functions(&conn).unwrap();
        run_migrations_up_to(&mut conn, version).unwrap();
        conn
    }

    #[test]
    fn a_library_that_used_them_loses_them_and_nothing_else() {
        let mut conn = library(88);
        conn.execute_batch(
            "INSERT INTO local_device(id,device_id,created_at,last_opened_at) VALUES(1,'d','now','now');
             INSERT INTO books(id,title,author,format,file_name,file_size,created_at,updated_at)
               VALUES ('b','T','A','epub','t.epub',1,'2026-01-01','2026-01-01');
             INSERT INTO context_bundles VALUES ('v','profile','user',NULL,'{}','now','e');
             INSERT INTO context_bundle_items VALUES ('v',0,'book','b','r');
             INSERT INTO atomic_receipts VALUES ('agent:global:t','r','h','{}','{}','{}');
             INSERT INTO durable_jobs VALUES ('agent:global:t','j','{}','{}','1','now','now');",
        )
        .unwrap();
        let watched: i64 = conn
            .query_row(
                "SELECT counter FROM context_bundle_source_clock",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(watched > 0, "the old triggers were at work");

        run_migrations(&mut conn).unwrap();

        assert_eq!(objects(&conn), objects(&library(i64::MAX)));
        let title: String = conn
            .query_row("UPDATE books SET title='New' RETURNING title", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(title, "New");
        let left: Vec<String> = objects(&conn)
            .into_iter()
            .map(|(name, _)| name)
            .filter(|name| {
                ["context_", "atomic_", "durable_"]
                    .iter()
                    .any(|prefix| name.contains(prefix))
            })
            .collect();
        assert_eq!(left, Vec::<String>::new());
    }

    /// The log keeps what older builds wrote, and other devices may still send it.
    #[test]
    fn a_published_bundle_in_the_log_changes_nothing_and_holds_nothing_back() {
        let mut conn = library(i64::MAX);
        let event = EventRow {
            id: "bundle".into(),
            event_type: "context.bundlePublished".into(),
            hlc: Hlc {
                wall_ms: 1_780_000_000_000,
                counter: 0,
                device_id: "other".into(),
            },
            schema_version: None,
            aggregate_type: Some("contextBundle".into()),
            aggregate_id: Some("v".into()),
            actor_id: None,
            origin: None,
            created_at: None,
            payload: json!({ "version": "v", "kind": "profile", "content": {} }),
        };
        commit_events_inner(&mut conn, &[event]).unwrap();
        let dormant: i64 = conn
            .query_row("SELECT count(*) FROM dormant_events", [], |row| row.get(0))
            .unwrap();
        assert_eq!(dormant, 0);
        assert!(verify_inner(&Db::new(conn)).unwrap().consistent);
    }
}
