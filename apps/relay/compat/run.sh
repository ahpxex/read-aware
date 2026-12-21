#!/usr/bin/env bash
# A released sync client against a relay, in process.
#
#   apps/relay/compat/run.sh v0.7.0            # the v0.7.0 client against this relay
#   apps/relay/compat/run.sh current v0.7.1    # this client against the v0.7.1 relay
#
# Each argument is a git ref (a release tag) or `current`, this checkout. A
# ref gets a temporary worktree with its own dependencies installed from its
# lockfile, and client-relay.compat.ts loads that release's web sync client
# or relay handler from it (see the file's header). The relay is the second
# argument, `current` when omitted. Nothing leaves the process: the relay is
# the request handler over in-memory SQLite, as in apps/relay/test.
set -euo pipefail

client_ref="${1:?usage: run.sh <client ref|current> [<relay ref|current>]}"
relay_ref="${2:-current}"
repo="$(git rev-parse --show-toplevel)"
work="$(mktemp -d "${TMPDIR:-/tmp}/ra-relay-compat.XXXXXX")"
cleanup() {
	for checkout in "$work"/checkout-*; do
		if [ -d "$checkout" ]; then git -C "$repo" worktree remove --force "$checkout" || true; fi
	done
	rm -rf "$work"
}
trap cleanup EXIT

# Set variable $2 to the root of ref $1's checkout, made on first use.
checkout_root() {
	local ref="$1" dir
	if [ "$ref" = current ]; then
		dir="$repo"
	else
		dir="$work/checkout-${ref//\//_}"
		if [ ! -d "$dir" ]; then
			git -C "$repo" worktree add --detach "$dir" "$ref^{commit}" >/dev/null
			(cd "$dir" && bun install --frozen-lockfile --ignore-scripts >/dev/null)
		fi
	fi
	printf -v "$2" '%s' "$dir"
}

checkout_root "$client_ref" client_root
checkout_root "$relay_ref" relay_root

# The fake device the suite drives comes from the client's own
# sync-test-kit.ts, which arrived in v0.5.1. v0.5.0 has the same local-store
# interface (sync-engine.ts `SyncLocalStore`), so it gets v0.5.1's kit.
kit="apps/web/src/platform/sync/sync-test-kit.ts"
if [ ! -f "$client_root/$kit" ]; then
	git -C "$repo" show "v0.5.1:$kit" >"$client_root/$kit"
fi

cd "$repo/apps/relay"
RA_COMPAT_CLIENT="$client_root" RA_COMPAT_RELAY="$relay_root" bun test ./compat/client-relay.compat.ts
