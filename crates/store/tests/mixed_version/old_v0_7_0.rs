//! The old device of a mixed-version sync run on v0.7.0 (schema v66). See
//! `scenario.rs`.
// The shared files hold both devices' names; this side uses some.
#![allow(dead_code)]
include!("mixed_peer/peer.rs");
include!("mixed_peer/scenario.rs");
include!("mixed_peer/old_device.rs");

/// The outbox before it paged by stamp (v0.7.1).
fn outbox_page(conn: &rusqlite::Connection, limit: i64) -> Result<Vec<EventRow>, CommandError> {
    sync_outbox_events_inner(conn, limit)
}

const WRITES_TAGS: bool = true;

/// Refusals that stop this release's pull, all its own rules for concurrent
/// edits that later releases corrected. It reads every event this build
/// writes (R5); what stops it is
/// - the per-book tag limit checked when a tagging applies: two devices that
///   together tag a book past it stop the merge on the event that crosses it
///   (v0.7.1 parks such an event; this build binds the limit to the writer);
/// - a highlight written on one device for a book copy another device merged
///   away: re-routed to the keeper, its source range still names the copy,
///   and this release refuses the mismatch (v0.7.1 parks it, this build moves
///   the range with it).
/// The page stays unapplied until the device updates; the run checks that it
/// then converges.
const ALLOWED_STALLS: &[&str] = &["library/too-many-tags", "annotations/invalid-input"];
