#!/usr/bin/env bash
# Mixed-version sync between a release's store and this build's.
#
#   crates/store/tests/mixed_version/run.sh v0.7.1
#
# Plays scenario.rs between two devices on one account: an old device running
# the release's own store code, compiled from a temporary worktree of the tag
# and starting from that release's upgrade fixture library, and a new device
# running this checkout's store on a fresh library. The rounds alternate
# between the two builds (old_device.rs in the release's checkout,
# tests/mixed_version_sync.rs here) and exchange events through a mailbox file
# in a temporary directory, as the sync envelope carries them; the last round
# opens the old device's library with this build, as an update does, and
# checks that the two converge. Nothing touches the app's real data.
set -euo pipefail

tag="${1:?usage: run.sh <release tag>}"
repo="$(git rev-parse --show-toplevel)"
here="$repo/crates/store/tests/mixed_version"
fixture="$repo/crates/store/tests/upgrade/fixtures/$tag"

# The old device's entry file by store API era. A release whose store API
# changed under these files gets a copy adapted to it (see
# docs/development/testing.md).
case "$tag" in
v0.6.1[1-9]) entry=old_v0_6.rs ;;
v0.7.0) entry=old_v0_7_0.rs ;;
v0.7.* | v0.8.*) entry=old_v0_7.rs ;;
*)
	echo "run.sh: no old-device entry is mapped for $tag; add one (see docs/development/testing.md)" >&2
	exit 2
	;;
esac
if [ ! -d "$fixture/library" ]; then
	echo "run.sh: $tag has no upgrade fixture; generate it first (crates/store/tests/upgrade/generate.sh)" >&2
	exit 2
fi

commit="$(git -C "$repo" rev-parse "$tag^{commit}")"
work="$(mktemp -d "${TMPDIR:-/tmp}/ra-mixed-sync.XXXXXX")"
checkout="$work/checkout"
git -C "$repo" worktree add --detach "$checkout" "$commit" >/dev/null
cleanup() {
	git -C "$repo" worktree remove --force "$checkout" || true
	rm -rf "$work"
}
trap cleanup EXIT

mkdir -p "$work/run"
cp -R "$fixture/library" "$work/run/old"
export RA_MIXED_WORK="$work/run"
export RA_MIXED_BOOKS="$repo/crates/store/tests/upgrade/books"
export RA_MIXED_TAG="$tag"

tests="$checkout/crates/store/tests"
mkdir -p "$tests/mixed_peer"
cp "$here/$entry" "$tests/mixed_peer.rs"
cp "$here/peer.rs" "$here/scenario.rs" "$here/old_device.rs" "$tests/mixed_peer/"

# Both builds compile first, so the rounds run back to back.
(cd "$checkout" && cargo test -p read-aware-store --test mixed_peer --no-run)
(cd "$repo" && cargo test -p read-aware-store --test mixed_version_sync --no-run)

old() { (cd "$checkout" && cargo test -q -p read-aware-store --test mixed_peer -- --ignored --exact "$1" --nocapture); }
new() { (cd "$repo" && cargo test -q -p read-aware-store --test mixed_version_sync -- --ignored --exact "$1" --nocapture); }

old r1_old_device_publishes_its_library
new r2_new_device_imports_then_joins
old r3_old_device_writes_while_apart
new r4_new_device_writes_the_new_release
old r5_old_device_pulls_the_new_release
new r6_new_device_edits_while_apart
old r7_old_device_writes_then_pulls_the_concurrent_edits
new r8_both_devices_converge_after_the_old_device_updates
echo "mixed-version sync with $tag ($commit) converged"
