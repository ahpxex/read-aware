//! The old device of a mixed-version sync run on v0.7.1 on (schema v72). See
//! `scenario.rs`.
// The shared files hold both devices' names; this side uses some.
#![allow(dead_code)]
include!("mixed_peer/peer.rs");
include!("mixed_peer/scenario.rs");
include!("mixed_peer/old_device.rs");

fn outbox_page(conn: &rusqlite::Connection, limit: i64) -> Result<Vec<EventRow>, CommandError> {
    sync_outbox_events_inner(conn, limit, None)
}

const WRITES_TAGS: bool = true;

/// From v0.7.1 an event the store cannot apply is parked (`dormant_events`)
/// instead of refusing its page, so no pull may stop.
const ALLOWED_STALLS: &[&str] = &[];
