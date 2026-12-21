// The scenario both devices of a mixed-version sync run play, and the names
// they share. Included by both sides, like `peer.rs`.
//
// The old device O runs a release's store on that release's upgrade fixture
// library; the new device N runs this build's store on a fresh library. The
// relay between them is `peer.rs`'s mailbox. Rounds, in order (`run.sh`):
//
//   R1 (O) pushes its whole library: the release's own events.
//   R2 (N) imports copies of garden.epub, river.fb2 and tales.txt (the same
//      files O holds, so the pairs are the duplicates a merge offers) and
//      night.cbz, pushes them, then pulls O's history: every old event must
//      apply here, none dormant.
//   R3 (O) pulls N's imports, then writes while apart (B1): removes tales,
//      N's garden copy and notes; removes the "To Read" collection; tags
//      garden past half the per-book limit (releases that know tags); sets
//      the app settings. Pushes.
//   R4 (N) writes what only the newer release writes, with nothing to
//      conflict over (A1): series metadata on garden; tags, a rating and
//      spoiler protection on river, a reminder on night, a reading session,
//      a chat whose turn failed (error code) and whose tool calls ended
//      interrupted and failed with a code, the menu arrangement and the app
//      settings, a font whose weightMax is null. Pushes.
//   R5 (O) pulls A1 (and B1 back): the newer release's events applied by the
//      old store. The pull must never stop; its projections stay a replay of
//      its own log, and what it does not know goes dormant (v0.7.1 on) or is
//      skipped as an unknown type (earlier releases).
//   R6 (N) writes concurrently with B1, not having pulled it (A2): merges its
//      tales copy into tales (removed first by O), highlights its garden copy
//      and merges it into garden (removed first by O), merges its river copy
//      into river; notes on, tags, stars and sets a reminder on notes
//      (removed by O); files night into "To Read" (removed by O); tags garden
//      past the other half. Pushes.
//   R7 (O) writes again without having pulled A2 (B2): highlights N's river
//      copy, then removes it — the copy A2 merged away — and sets the app
//      settings last. Pushes, then pulls A2. The pull may stop only on a
//      refusal the era's entry file lists as a known limit of that release
//      (its own concurrency rules, which two devices on that release hit
//      too); the projections stay a replay of the log either way.
//   R8 (N) pulls B1 and B2 (old events, none dormant). Then O updates: its
//      library is opened by this build (`init_db` migrations, the boot's
//      `finalize_staged_events`), which must leave projections equal to the
//      log's replay; it pulls what it had not applied, and both sync once
//      more. Both logs hold the same events, nothing is dormant, each
//      projection is its log's replay, every domain projection is identical,
//      and the documented outcomes hold (`mixed_version_sync.rs`).
//
// Plugin documents are not in the scenario: they are device-local rows
// (no events), so sync never carries them; the upgrade fixtures cover them.

/// The fixture's "To Read" collection (`generators/store/common.rs`).
const LATER: &str = "c0110000-0000-4000-8000-000000000002";
const APP_SETTINGS: &str = "read-aware-app-settings";
const MENU_CONFIG: &str = "read-aware-menu-config";
/// O's highlight on N's river copy, written after A merged that copy away.
const RIVER_COPY_HIGHLIGHT: &str = "mixed-hl-river-copy";
/// N's highlight on its garden copy, which B1 removed before A merged it.
const GARDEN_COPY_HIGHLIGHT: &str = "mixed-hl-garden-copy";
/// Tags each device adds to garden: together past the per-book limit of 64.
const TAGS_PER_DEVICE: usize = 35;

fn tag_names(device: &str) -> Vec<String> {
    (1..=TAGS_PER_DEVICE)
        .map(|n| format!("{device}-tag-{n:02}"))
        .collect()
}

/// The app settings O writes last (B2), which every device ends on.
fn last_app_settings() -> Value {
    json!({"theme": "sepia", "language": "en"})
}
