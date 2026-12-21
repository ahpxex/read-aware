//! Upgrade-fixture generator for v0.7.0 (schema v66): adds book metadata,
//! tags, ratings and spoiler protection. See `store/common.rs`.
include!("upgrade_fixture_gen/common.rs");
include!("upgrade_fixture_gen/metadata.rs");

#[test]
#[ignore = "writes an upgrade fixture; run by crates/store/tests/upgrade/generate.sh"]
fn generate_upgrade_fixture() {
    generate(write_metadata, read_metadata);
}
