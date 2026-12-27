# Contributing to ReadAware

Bug reports, ideas and pull requests are welcome. For anything larger than a
fix, open an [issue](https://github.com/ahpxex/read-aware/issues) or ask on the
[Discord](https://discord.gg/whDrKXwHWU) first, so that we agree on the approach
before you write it.

## Working on the code

1. Install [Bun](https://bun.sh) and the Rust toolchain pinned in
   `rust-toolchain.toml`, then run `bun install`.
2. `bun run dev` starts the desktop app.
3. Read [`AGENTS.md`](AGENTS.md): it holds the architecture, the interface rules
   and how to test a change.
4. Run `bun run ci` before you open the pull request, and say in it what you
   changed, why, and how you checked it.

Plugins live outside this process: the
[plugin guide](https://readaware.app/docs/plugins) explains how to write and
publish one under any license you like.

## The license of your contribution

ReadAware is published under the [GNU AGPL-3.0](LICENSE), and it is also
distributed through app stores, such as Apple's App Store, whose own terms for
downloaded apps conflict with the AGPL. Every author of the code has to allow
that, so by submitting a contribution you agree that:

- it is your own work, or you have the right to submit it;
- it is licensed under the license of the part you change: the AGPL-3.0, or MIT
  in [`packages/plugin-types`](packages/plugin-types/LICENSE);
- in addition, you permit the maintainer of ReadAware to distribute it, as part
  of ReadAware, through app stores under those stores' terms.

You keep the copyright to your work, and the source stays open under the same
license. If you cannot agree to this, say so in the pull request before it is
merged.
