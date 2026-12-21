//! Upgrade-fixture generator for v0.7.1 on (schema v72): adds reminders to
//! v0.7.0's dataset. See `store/common.rs`.
include!("upgrade_fixture_gen/common.rs");
include!("upgrade_fixture_gen/metadata.rs");
include!("upgrade_fixture_gen/reminders.rs");

#[test]
#[ignore = "writes an upgrade fixture; run by crates/store/tests/upgrade/generate.sh"]
fn generate_upgrade_fixture() {
    generate(
        |g, s| {
            write_metadata(g, s);
            write_reminders(g, s);
        },
        |g, s, manifest| {
            read_metadata(g, s, manifest);
            read_reminders(g, s, manifest);
        },
    );
}
