//! Upgrade-fixture generator for v0.7.2 on (schema v84): adds questions kept
//! with their chapter, marks on answers and a removed book kept to v0.7.1's
//! dataset. See `store/common.rs`.
include!("upgrade_fixture_gen/common.rs");
include!("upgrade_fixture_gen/metadata.rs");
include!("upgrade_fixture_gen/reminders.rs");
include!("upgrade_fixture_gen/questions.rs");

#[test]
#[ignore = "writes an upgrade fixture; run by crates/store/tests/upgrade/generate.sh"]
fn generate_upgrade_fixture() {
    generate(
        |g, s| {
            write_metadata(g, s);
            write_reminders(g, s);
            write_questions(g, s);
        },
        |g, s, manifest| {
            read_metadata(g, s, manifest);
            read_reminders(g, s, manifest);
            read_questions(g, s, manifest);
        },
    );
}
