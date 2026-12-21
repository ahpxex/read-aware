//! The old device of a mixed-version sync run on v0.6.11–v0.6.12 (schema v63),
//! the first releases with `crates/store`. See `scenario.rs`.
// The shared files hold both devices' names; this side uses some.
#![allow(dead_code)]
include!("mixed_peer/peer.rs");
include!("mixed_peer/scenario.rs");
include!("mixed_peer/old_device.rs");

/// The outbox before it paged by stamp (v0.7.1).
fn outbox_page(conn: &rusqlite::Connection, limit: i64) -> Result<Vec<EventRow>, CommandError> {
    sync_outbox_events_inner(conn, limit)
}

/// Tags arrived in v0.7.0.
const WRITES_TAGS: bool = false;

/// Refusals that stop this release's pull, all its own rules for concurrent
/// edits that later releases corrected. It skips event types it does not
/// know, and reads every event this build writes (R5); what stops it is a
/// highlight written on one device for a book copy another device merged
/// away: re-routed to the keeper, its source range still names the copy, and
/// this release refuses the mismatch on apply instead of re-homing the range
/// (v0.7.1 parks it, this build moves the range with it). The page stays
/// unapplied until the device updates; the run checks that it then converges.
const ALLOWED_STALLS: &[&str] = &["annotations/invalid-input"];
