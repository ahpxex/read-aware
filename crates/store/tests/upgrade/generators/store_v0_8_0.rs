//! Upgrade-fixture generator for v0.8.0 on (schema v86): adds an answer that
//! names its question, and the days books were finished, to v0.7.2's dataset.
//! See `store/common.rs`.
include!("upgrade_fixture_gen/common.rs");
include!("upgrade_fixture_gen/metadata.rs");
include!("upgrade_fixture_gen/reminders.rs");
include!("upgrade_fixture_gen/questions.rs");
include!("upgrade_fixture_gen/answers.rs");

#[test]
#[ignore = "writes an upgrade fixture; run by crates/store/tests/upgrade/generate.sh"]
fn generate_upgrade_fixture() {
    generate(
        |g, s| {
            write_metadata(g, s);
            write_reminders(g, s);
            write_questions(g, s);
            write_answers(g, s);
        },
        |g, s, manifest| {
            read_metadata(g, s, manifest);
            read_reminders(g, s, manifest);
            read_questions(g, s, manifest);
            read_answers(g, manifest);
        },
    );
}
