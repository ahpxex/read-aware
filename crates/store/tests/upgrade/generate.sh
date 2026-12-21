#!/usr/bin/env bash
# Regenerate one upgrade fixture from a release tag's own code.
#
#   crates/store/tests/upgrade/generate.sh v0.7.1 [--backup]
#
# Checks the tag out in a temporary worktree, runs that release's storage code
# (and, from v0.6.12 on, its `ra` CLI) against a fresh library in a temporary
# directory, and replaces fixtures/<tag>/ with the result: the library
# directory (read-aware.db plus the blob files it references) and
# manifest.json, which the generator reads back through the release's own read
# APIs. `crates/store/tests/upgrade_fixtures.rs` upgrades a copy of each
# fixture to the current schema and checks it against its manifest.
#
# With --backup (releases from v0.6.5 on, which have the full-backup
# pipeline), the release also captures a full backup of a copy of that library
# and encrypts it as backup.age, which the desktop crate's
# `full_backups_from_released_builds_restore_into_this_build` restores.
#
# Nothing here touches the app's real data directory: every library lives
# under the temporary directory and is passed explicitly.
set -euo pipefail

tag="${1:?usage: generate.sh <release tag> [--backup]}"
backup=no
if [ "${2:-}" = "--backup" ]; then
	backup=yes
elif [ -n "${2:-}" ]; then
	echo "generate.sh: unknown option ${2}" >&2
	exit 2
fi
repo="$(git rev-parse --show-toplevel)"
here="$repo/crates/store/tests/upgrade"

# Which generator a release runs, and where its storage code lives. A new
# release whose store API still compiles against the newest generator reuses
# it; one that changed it gets a copy adapted to the new API.
case "$tag" in
v0.4.*) era=desktop generator=desktop_v0_4.rs ;;
v0.5.*) era=desktop generator=desktop_v0_5.rs ;;
v0.6.[0-4]) era=desktop generator=desktop_v0_6.rs ;;
v0.6.[5-9] | v0.6.10) era=desktop generator=desktop_v0_6.rs has_backup=yes ;;
v0.6.1[1-9]) era=store generator=store_v0_6.rs has_backup=yes ;;
v0.7.0) era=store generator=store_v0_7_0.rs has_backup=yes ;;
v0.7.*) era=store generator=store_v0_7.rs has_backup=yes ;;
*)
	echo "generate.sh: no generator is mapped for $tag; add one (see docs/development/testing.md)" >&2
	exit 2
	;;
esac
if [ "$backup" = yes ] && [ "${has_backup:-no}" != yes ]; then
	echo "generate.sh: $tag predates the full-backup pipeline (v0.6.5)" >&2
	exit 2
fi

commit="$(git -C "$repo" rev-parse "$tag^{commit}")"
work="$(mktemp -d "${TMPDIR:-/tmp}/ra-upgrade-fixture.XXXXXX")"
checkout="$work/checkout"
out="$work/out"
mkdir -p "$out"
git -C "$repo" worktree add --detach "$checkout" "$commit" >/dev/null
cleanup() {
	git -C "$repo" worktree remove --force "$checkout" || true
	rm -rf "$work"
}
trap cleanup EXIT

export RA_UPGRADE_FIXTURE_OUT="$out"
export RA_UPGRADE_BOOKS="$here/books"
export RA_UPGRADE_TAG="$tag"
export RA_UPGRADE_COMMIT="$commit"

# The desktop crate of the release: where storage lived before crates/store,
# and where the full-backup pipeline still lives.
crate="$checkout/apps/desktop/src-tauri"
prepare_desktop_crate() {
	# `generate_context!` and the bundled plugins embed build output that a
	# test of the storage code never reads; empty directories satisfy them.
	mkdir -p "$checkout/apps/web/dist"
	grep -rhoE 'plugins/[a-z0-9-]+/dist' "$crate/src" | sort -u | while read -r dist; do
		mkdir -p "$checkout/$dist"
	done
}

case "$era" in
desktop)
	# The generator is a unit test inside the desktop crate, where that
	# release's storage module lived. Tauri's mock runtime stands in for the
	# app so the release's IPC commands run unchanged.
	prepare_desktop_crate
	cp "$here/generators/$generator" "$crate/src/storage/upgrade_fixture_gen.rs"
	printf '\n#[cfg(test)]\nmod upgrade_fixture_gen;\n' >>"$crate/src/storage/mod.rs"
	awk '{ print } /^\[dev-dependencies\]$/ { print "tauri = { version = \"2\", features = [\"test\"] }" }' \
		"$crate/Cargo.toml" >"$crate/Cargo.toml.next"
	mv "$crate/Cargo.toml.next" "$crate/Cargo.toml"
	(cd "$crate" && cargo test --lib upgrade_fixture_gen -- --ignored --nocapture)
	;;
store)
	# Books go in through the release's own `ra import`; the generator, an
	# integration test of that release's store crate, writes the rest.
	(cd "$checkout" && cargo build -p read-aware-cli)
	ra=("cargo" "run" "--quiet" "-p" "read-aware-cli" "--" "--data-dir" "$out/library")
	(cd "$checkout" && "${ra[@]}" init)
	(cd "$checkout" && "${ra[@]}" import \
		"$here/books/garden.epub" "$here/books/notes.pdf" "$here/books/tales.txt" \
		"$here/books/river.fb2" "$here/books/night.cbz" "$here/books/tales-second.txt")
	mkdir -p "$checkout/crates/store/tests"
	cp "$here/generators/$generator" "$checkout/crates/store/tests/upgrade_fixture_gen.rs"
	cp -R "$here/generators/store" "$checkout/crates/store/tests/upgrade_fixture_gen"
	(cd "$checkout" && cargo test -p read-aware-store --test upgrade_fixture_gen -- --ignored --nocapture)
	;;
esac

if [ "$backup" = yes ]; then
	# The release's own capture and encryption, as a unit test of its desktop
	# crate, over a copy of the library the generator just wrote.
	[ "$era" = desktop ] || prepare_desktop_crate
	cp "$here/generators/desktop_backup.rs" "$crate/src/storage/upgrade_fixture_backup.rs"
	printf '\n#[cfg(test)]\nmod upgrade_fixture_backup;\n' >>"$crate/src/storage/mod.rs"
	(cd "$crate" && cargo test --lib upgrade_fixture_backup -- --ignored --nocapture)
fi

rm -rf "$here/fixtures/$tag"
mkdir -p "$here/fixtures/$tag"
cp -R "$out/library" "$here/fixtures/$tag/library"
cp "$out/manifest.json" "$here/fixtures/$tag/manifest.json"
# Lock and presence files belong to a running process, not to the library.
find "$here/fixtures/$tag/library" \( -name '*.lock' -o -name 'read-aware.db-wal' -o -name 'read-aware.db-shm' \) -delete
find "$here/fixtures/$tag/library" -mindepth 1 -type d -empty -delete
if [ "$backup" = yes ]; then
	cp "$out/backup.age" "$here/fixtures/$tag/backup.age"
fi
echo "fixtures/$tag regenerated from $commit"
