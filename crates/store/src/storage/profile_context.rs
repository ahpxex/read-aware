//! Prompt-only read set: no entity registry scan and no evidence text over IPC.
use super::{identity_consolidation as identity, user_profile};
use crate::error::CommandError;
use rusqlite::Connection;
use schemars::JsonSchema;
use serde::Serialize;

#[derive(Debug, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ProfileContextSnapshot {
    pub profile: user_profile::ProfileSnapshot,
    pub derived: Option<serde_json::Value>,
    pub source_conditions: Vec<identity::IdentitySource>,
}

/// What the summary worked out from the reader's memories is worth now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DerivedStatus {
    Absent,
    /// Written by a build whose shape this one does not know.
    Invalid,
    /// The memories it was worked out from have changed since.
    Stale,
    Current,
}

impl ProfileContextSnapshot {
    /// The derived summary, only while it still follows from the memories it
    /// names: a stale claim is never handed out as a fact about the reader.
    /// The same verdict as `identityProfileContext` in packages/core.
    pub fn derived_summary(&self) -> (DerivedStatus, Option<String>) {
        let Some(derived) = self.derived.as_ref().filter(|value| !value.is_null()) else {
            return (DerivedStatus::Absent, None);
        };
        match serde_json::from_value::<identity::ConsolidatedProfile>(derived.clone()) {
            Ok(derived) if derived.version == 1 => {
                if derived.sources == self.source_conditions {
                    (DerivedStatus::Current, Some(derived.summary))
                } else {
                    (DerivedStatus::Stale, None)
                }
            }
            _ => (DerivedStatus::Invalid, None),
        }
    }
}

pub fn profile_context_inner(
    conn: &mut Connection,
) -> Result<ProfileContextSnapshot, CommandError> {
    let tx = conn.transaction()?;
    user_profile::require_initialized(&tx)?;
    let profile = user_profile::read_snapshot(&tx)?;
    let derived = identity::read_derived(&tx)?;
    let source_conditions = if derived.is_some() {
        identity::source_conditions(&identity::read_sources(&tx)?)
    } else {
        Vec::new()
    };
    tx.commit()?;
    Ok(ProfileContextSnapshot {
        profile,
        derived,
        source_conditions,
    })
}

#[cfg(test)]
mod tests {
    use super::super::{apply_connection_pragmas, register_sql_functions, run_migrations};
    use super::*;

    #[test]
    fn context_skips_memory_when_absent_and_never_reads_the_entity_registry() {
        let mut conn = Connection::open_in_memory().unwrap();
        apply_connection_pragmas(&conn).unwrap();
        register_sql_functions(&conn).unwrap();
        run_migrations(&mut conn).unwrap();
        // A schema fault makes accidental scans observable, without a fake query engine.
        conn.execute_batch("ALTER TABLE memories RENAME TO hidden_memories; ALTER TABLE entities RENAME TO hidden_entities;").unwrap();
        let absent = profile_context_inner(&mut conn).unwrap();
        assert!(absent.derived.is_none());
        assert!(absent.source_conditions.is_empty());
        conn.execute("INSERT INTO user_profile(id,traits_json,created_at,updated_at,updated_event_id) VALUES('local','{\"consolidated\":{\"version\":999}}','old','old','event')", []).unwrap();
        assert!(profile_context_inner(&mut conn).is_err());
        conn.execute_batch("ALTER TABLE hidden_memories RENAME TO memories;")
            .unwrap();
        let invalid = profile_context_inner(&mut conn).unwrap();
        assert_eq!(invalid.derived.unwrap()["version"], 999);
        assert!(invalid.source_conditions.is_empty());
    }

    #[test]
    fn a_derived_summary_is_handed_out_only_while_its_memories_are_the_ones_it_came_from() {
        let source = |revision: &str| identity::IdentitySource {
            memory_id: "m1".into(),
            revision: revision.into(),
        };
        let verdict = |derived: Option<serde_json::Value>, revision: &str| {
            ProfileContextSnapshot {
                profile: user_profile::ProfileSnapshot {
                    summary: None,
                    revision: String::new(),
                },
                derived,
                source_conditions: vec![source(revision)],
            }
            .derived_summary()
        };
        let derived = |version: u8| {
            Some(serde_json::json!({
                "version": version, "summary": "Reads at night.",
                "sources": [{ "memoryId": "m1", "revision": "r1" }], "entityEvidence": [],
            }))
        };
        assert_eq!(verdict(None, "r1"), (DerivedStatus::Absent, None));
        assert_eq!(
            verdict(derived(1), "r1"),
            (DerivedStatus::Current, Some("Reads at night.".into()))
        );
        assert_eq!(verdict(derived(1), "r2"), (DerivedStatus::Stale, None));
        assert_eq!(verdict(derived(2), "r1"), (DerivedStatus::Invalid, None));
        assert_eq!(
            verdict(Some(serde_json::json!({ "text": "old" })), "r1"),
            (DerivedStatus::Invalid, None)
        );
    }
}
