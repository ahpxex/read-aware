//! Upgrade-fixture generator for v0.6.11–v0.6.12 (schema v63): the first
//! releases with `crates/store` and the `ra` CLI. See `store/common.rs`.
include!("upgrade_fixture_gen/common.rs");

#[test]
#[ignore = "writes an upgrade fixture; run by crates/store/tests/upgrade/generate.sh"]
fn generate_upgrade_fixture() {
    generate(|_, _| {}, |_, _, _| {});
}
