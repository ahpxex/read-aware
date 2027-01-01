# ReadAware

AI-native desktop reading app. Bun workspaces and Turborepo; React 19,
TanStack Router, Jotai, Tailwind CSS v4, Vite, and Tauri 2.
`AGENTS.md` links to this file; maintain one shared set of project instructions.

## Delivery

- Complete the requested behavior and its agreed acceptance. Continue through
  implementation, relevant verification, and fixes caused by the change without
  pausing for approval of each routine local step.
- Keep the scope finite. A reference's future design or old pending item does not
  become a new deliverable. Once the agreed criteria are met, finish; explain any
  remaining external blocker or deferred acceptance accurately.
- Preserve unrelated worktree changes. Automatically commit coherent units after
  appropriate validation, staging only their files. Push only when authorized.

## Architecture

- The shipping app is desktop-only. `apps/web` supplies Tauri's frontend and local
  dev/Storybook; `apps/landing` is the separate public marketing site.
- `apps/cli` is a headless ReadAware without the agent (`ra`, a Rust binary on
  `crates/store`): it reads and writes the desktop app's data and imports books
  through the same import pipeline, under the same storage contract below. It
  works standalone, opening the same SQLite store directly whether or not the app
  is running; there is one CLI and one data path, not a separate IPC mode.
- Data and retrieval stay on-device: SQLite is the source of truth, with FTS and
  structured retrieval. No embeddings/vector store in the default architecture.
  Local reading and data operations work offline; LLM inference uses remote BYO
  keys or a thin proxy.
- Business state writes use domain commands and `commit_events`. Event append and
  projection updates share one transaction; native committers follow the same
  contract. Use the existing `StorageAdapter` and domain seams. Rebuild projections
  with the shared rules in `crates/store/src/storage/apply.rs`; device-local
  settings, chat presentation, task state and legacy data have separate retention
  rules, so not every SQLite row can be rebuilt from events.
- Sync relays E2E-encrypted events and blobs. Business logic and projections stay
  on-device; projections are not independently synced as authoritative rows.
- One core agent orchestrates deterministic pipelines. Continuity lives in memory,
  not a transcript dump. In-book chat is one persistent surface per book; global
  chat supports user-created threads. Memory never splits per chat thread.
- Design memory retrieval around scope, reading progress, relevance and feedback.
  Memory writes and consolidation must account for promotion, conflicts, deduplication,
  entity identity and forgetting.
- Plugins are measured by what a Minecraft mod can do, and their building blocks come from taking
  our own pages apart, never from listing what a plugin might want. Do not add a function or a
  contribution point to the plugin contract unless one of our own features is written on it in the
  same change ([Where Blocks Come From](docs/plugins/plugin-system.md#where-blocks-come-from)).
- The agent acts on the app through its data and state, never by imitating the interface: no tool
  opens a page to press a button, moves focus or folds a panel. A tool must be general, answer
  something a reader would ask for, and not be composable from the tools that exist.
- All of the reader's data leaves the app through one export (`crates/store/src/data_export.rs`).
  A new table is listed there as exported, or left out with its reason.
- `foliate-js` is the single reader engine. Its TypeScript source lives in
  `apps/web/foliate-js/src`; `build:foliate` compiles it into git-ignored static runtime
  modules under `apps/web/public/foliate-js`. Edit the source, never the emitted `.js`.
  Read original files without conversion or rebundling the engine; surface DRM as
  unsupported.
- A library book's file stays in the shell. For EPUB/CBZ and MOBI/AZW3, `crates/store`
  (`book_archive`, `palm_book`) reads it where it is stored: the engine asks for the
  documents or records it parses, text arrives decompressed, and a page loads its
  images and fonts from `rablob://localhost/{book,palm}/<bookId>/<sha256>/…`. The
  engine stays the only parser of a book's structure; the native side is a codec that
  mirrors the engine's byte for byte and must not become a second parser. Book
  resources are untrusted: serve passive media types only.

## Reuse existing components and architecture

- Before implementing, search the existing exports, component stories, hooks,
  services and similar call sites. Start from the established implementation and
  module boundaries. This applies to the desktop app, landing site and internal
  tools, not just shared packages.
- Prefer existing APIs and composition. If a concrete requirement exposes a small
  reusable gap, extend the existing implementation compatibly instead of copying
  it. Use the established domain, storage, IPC and state paths; do not create a
  parallel component, service, abstraction or directory merely for convenience.
- Add a new implementation only when the existing options cannot reasonably meet
  the requirement. Briefly state what was checked and the missing capability in
  the change description or a relevant code comment. Native elements inside
  shared controls, semantic document markup and specialized interactions without
  a suitable shared control are valid uses; a different appearance alone is not
  a reason to rebuild a control.

## UI and code structure

- Components render; hooks own React state, effects and orchestration; pure
  transformations belong in reusable modules. Keep these responsibilities separate.
- State lives where its readers are. State one component owns (drafts, open,
  busy and error flags) is `useState`. UI state several components read is a
  Jotai atom in `apps/web/src/state` or the feature's `state/`. Business data
  comes from its domain or platform store through that store's subscription
  (`useSyncExternalStore`). Never copy shared data into a component's own
  state, and never give a single component a private atom.
- Use `@read-aware/ui` components, `@read-aware/ui/cn`, and
  `@phosphor-icons/react` icons for UI. Shared components and their co-located
  Storybook stories live in `packages/ui/src`. Check `TextField`, `SearchField`,
  `TextArea`, `Select`, `Button`, `IconButton`, `ChoiceGroup`, `Tabs`, `Dialog`,
  `Sheet`, `Popover` and `DropdownMenu` before hand-writing equivalent controls.
- Configure shared controls through their supported props and theme tokens.
  Avoid broad page-level CSS that overrides their internal input/button padding,
  borders or focus states. Keep reusable styling and interaction changes in the
  shared component so callers do not maintain competing versions.
- Follow tokens in `apps/web/src/index.css`: paper backgrounds, stone colors,
  and one type scale: `text-eyebrow` 11, `text-caption` 12, `text-label` 13, `text-sm`,
  `text-base`, then `text-lg` and `text-2xl` for titles
  ([Typography](packages/ui/src/docs/Typography.mdx)). Rows are separated by space, not
  by lines ([Spacing](packages/ui/src/docs/Spacing.mdx)). Keep the interface quiet:
  no gradients, decorative badges or ornamental highlights. Color is for errors and
  destructive actions (`danger`) and for the reader's own marks; what went well is not
  green ([Colors](packages/ui/src/docs/Colors.mdx)). Use serif for display
  and sans for other text; `stone-600` is the minimum body text color on paper.
- Corners are restrained and named by role (`packages/ui/src/radius.css`):
  `rounded-mark` 4px, `rounded-control` 6px, `rounded-surface` 8px, `rounded-fine`
  2px for glyph-sized marks. Anything attached to a window edge stays square.
  `bun run lint` rejects Tailwind's stock radius classes in product code.
- Keep keyboard navigation, ARIA and ref behavior consistent with shared components.
  Product icons come from the icon library, not hand-drawn SVG in feature code.

## Errors and IPC

- Use `AppError` / `CommandError` and stable additive error codes from
  `packages/core/src/errors.ts` and `crates/store/src/error.rs`.
  Do not rename persisted codes. Import `invoke` through `platform/ipc`, which
  normalizes native failures, rather than directly from the Tauri API.
- Every desktop command carries `#[crate::ipc::contract]` above `#[tauri::command]`
  and fails with `CommandError`; its platform variants share one signature. After
  changing a command, a type it sends or receives, or an error code, regenerate
  `apps/desktop/src-tauri/ipc-contract.json` with
  `READAWARE_WRITE_IPC_CONTRACT=1 cargo test -p read-aware-desktop --lib ipc::`;
  the web tests' native shell checks stand-ins against it.
- Log raw errors; show localized messages through `describeError` or
  `describeErrorCode` in `apps/web/src/i18n/describe-error.ts`. Raw error strings
  do not belong in user-facing messages.
- A failed read shows an error, not an empty result. A failed write reports failure;
  optimistic local KV/secret state rolls back and emits `local-write-failed`.
- Use destructive `useToast` for failed actions, `InlineError` for persistent
  failures, and field `error` props for validation. Ordinary errors do not open
  dialogs; boot failures and error boundaries are separate surfaces. Offer retry
  only when `describeError().retryable` permits it; otherwise show the corrective
  action when available.
- Catch blocks need a user-facing result, a log, or a documented reason that
  ignoring the failure is correct. Background memory, digest, plugin and sync
  pipelines log degraded behavior through their logger.

## Verification

- Choose checks for the behavior and risk changed. Fix failures caused by this
  task; broaden or repeat checks when new changes, failures or unresolved concerns
  justify it. Types and mocks, real runtime behavior and deployment prove different
  boundaries.
- Import, reading, storage, IPC and AI integration acceptance uses the running
  Tauri app. Browser checks cover isolated frontend/layout behavior. Production
  CSP and packaging need the packaged desktop build.
- Drive the running app with Understudy, not by hand and not through an MCP:
  `bun run test:e2e` runs the desktop end-to-end tests (`apps/desktop/e2e`) in
  isolated instances that never take focus, and `bun run understudy …` (snapshot,
  click, fill, press, screenshot, launch, close) drives `bun run dev` or an
  isolated instance from the shell. A failed run prints the page that shows the app
  at each failure; `--hold` stops there to try on by hand. Add an e2e test when a
  change's acceptance can be expressed as one. Native open and save panels never
  appear in an isolated instance: the test answers them through Understudy's
  stand-ins, so open new dialogs through `apps/web/src/platform/native-dialog.ts`,
  links and folders through `native-opener.ts` or, natively, both through
  `src-tauri/src/stand_ins.rs`.
- `bun run sandbox` ([sandbox](docs/development/sandbox.md)) runs any number of
  instances side by side, each with its own data, around a local relay whose
  network can be broken per device, with a fake model and WebDAV server, and
  makes libraries of thousands of books for load tests. Use it for manual and
  exploratory checks, sync between devices, and anything that must stay open.
- `bun run test:e2e:perf` ([performance](docs/development/performance.md)) holds
  start, shelf, opening, turning, chat and import to limits of time, pauses and
  memory in an optimised build. Run the suite a change touches before and after
  it, and compare with `--metrics` and `--baseline`.
- [Test layers](docs/development/testing.md): unit, component, story, integration,
  reader runtime and e2e, and what each proves. Integration tests
  (`installAppDom`) stand in only for the native side, below `platform/ipc`.
- Component tests find what they check by role and accessible name through
  `dom.screen` and act on it through `dom.user` (Testing Library, bound to the
  test's own window by `installDom`), not by CSS selectors or synthetic single
  events; a selector is left only for what has no role, with a comment.
- Respect the agreed implementation and acceptance phases. Deferred runtime
  acceptance stays pending; local checks do not close that boundary.
- For documentation edits, validate facts and links. Check rendered layout or
  interactions when they change or the content creates a concrete rendering risk;
  unchanged templates do not require another full visual suite.

## Code and documentation

- `apps/web/src/domain`: shared reads, commands and subscriptions.
- `apps/web/src/features`: feature UI and orchestration; `platform/ipc` is the IPC seam.
- `crates/store`: the Tauri-free on-device store shared by the desktop app and the
  CLI: SQLite schema and migrations, event log and projections, blobs, import and
  metadata extraction. It must never depend on Tauri.
- `apps/desktop/src-tauri`: Tauri shell: IPC command wrappers over the store, OS
  and webview integration, and the full-backup pipeline.
- `apps/cli`: the `ra` binary (Rust), a thin command layer over `crates/store`. It ships
  inside the desktop bundles (`apps/desktop/scripts/build-desktop.ts`, which wraps
  `tauri build`), and Settings → General installs it (`src-tauri/src/command_line_tool`).
- `packages/core`: contracts, entities, events and `StorageAdapter`.
- `packages/agent`: agent runtime, tools, memory and context assembly.
- `packages/plugin-types` and `plugins`: public plugin API and first-party consumers.
- Inside `apps/web` and `apps/landing`, import across directories through the app's
  path aliases (tsconfig.json `paths`: `@/` is `src/`; web adds `@tests/` and
  `@foliate/`); `./` and `../` stay for neighbours. Packages use no aliases, and a
  module another workspace imports stays relative. `scripts/check-import-aliases.ts`
  enforces both in `bun run lint`, and its `--fix` rewrites.
- Understudy, the generic Tauri automation and e2e framework the desktop e2e tests
  use, lives in its own repository (github.com/ahpxex/understudy): the
  `tauri-plugin-understudy` crate and the `@ahpx/understudy` npm package, consumed
  here as released versions. ReadAware specifics live in `apps/desktop/e2e/readaware.ts`
  and `apps/desktop/understudy.config.ts`; changes to the framework itself go to its
  repository and arrive by a version bump.
- `marketing`: promotional material outside the product, such as the Remotion pitch video.

Read references when their subject is needed for the current task. The
[documentation index](docs/README.md) is the full map; `docs/archive/` contains
historical material, not current status or an automatic work queue.

| Task | Reference |
| --- | --- |
| Agent, memory and context design | [Agent architecture](docs/architecture/agent-architecture.md), [identity and profile](docs/architecture/identity-and-profile.md) |
| Storage or restore | [Data model](docs/architecture/data-model.md), [full backup](docs/features/full-backup.md), [data export](docs/features/data-export.md) |
| Sync behavior | [Sync engine](docs/architecture/sync-engine.md) |
| Plugin boundaries | [Plugin system](docs/plugins/plugin-system.md) |
| Agent behavior evals | `.agents/skills/evals/SKILL.md` |
| Desktop e2e tests and driving the app | [End-to-end testing](docs/development/e2e-testing.md), [Understudy](https://github.com/ahpxex/understudy#readme) |
| Authorized release work | `.agents/skills/publishing/SKILL.md` |

## Commands

Use bun from the repo root. Available scripts include `bun run dev` (Tauri),
`bun run dev:web`, `bun run dev:landing`, `bun run storybook`, `bun run test`,
`bun run typecheck`, `bun run lint`, `bun run format`, `bun run lint:deps`, `bun run build`,
`bun run build:desktop`, `bun run check:docs`, and `bun run check:models` (the Quint models of
sync, of a book's conversation and of the stats page in `specs`: change the model with the rule). `bun run ci` mirrors the `ci`
workflow's TypeScript job end to end; run it before pushing (`git push` runs it
automatically once `core.hooksPath` is set to `.githooks`, which the root
`prepare` script wires on `bun install`). Select relevant commands; package
scripts provide focused checks, such as `test:runtime` in `apps/web` for the reader
suites in headless Chrome. `bun run lint` is type-aware oxlint (`.oxlintrc.json`)
plus checks that no promise rejection is discarded without a log or a comment, that
no caught failure's own text reaches a user-facing surface, that corners use the
design system's named radii, that colors come from its tokens and not Tailwind's stock hues, that font sizes
come from its scale (`scripts/check-type-scale.ts`), that a `transition-[…]` list
names the properties Tailwind v4's `translate`/`scale`/`rotate` utilities write
(not `transform`), that imports use the apps' path aliases, that web tests stand in
for the native side only through the native shell (no hand-installed
`__TAURI_INTERNALS__`, no spy on `platform/ipc`), that every built-in
plugin has its own desktop e2e file (`apps/desktop/e2e/plugin-<id>.e2e.ts`), that
every release with an upgrade fixture is in the `compat` workflow's matrix, that
every counted phrase in the app and landing catalogs has exactly the plural forms
its language uses (`scripts/check-plural-forms.ts`), and that copy uses typographic
punctuation (`’`, “”, `…`; 「」 in Simplified Chinese; `scripts/check-copy-punctuation.ts`).
`bun run format` applies Biome (`biome.json`); Rust uses `cargo fmt` with the toolchain
pinned in `rust-toolchain.toml` (bump it together with the workflows' `toolchain:`).
The Rust crates form one Cargo workspace at the repo root (build output in `target/`):
run the CLI with `cargo run -p read-aware-cli -- <command>` and test a crate with
`cargo test -p read-aware-store` (or `read-aware-desktop`, `read-aware-cli`).
Every workflow takes Bun from `packageManager` (1.4.4), so a Bun bump edits that field
and the workspaces' `@types/bun`, nothing in `.github/workflows`. Every `dist`
directory is build output and ignored by git, plugin bundles included. The desktop
crate embeds `plugins/*/dist` at compile time: `tauri dev` and `tauri build` build
the plugins first, and a bare `cargo` build or test of `read-aware-desktop` needs
`bun run --filter @read-aware/desktop prepare:plugins` once in a fresh checkout.
`.github/workflows/ci.yml` gates PRs and `main` on typecheck, lint, formatting, tests, `lint:deps`,
docs, the runtime suites, rustfmt/clippy, the native Rust tests on macOS, Linux and
Windows, a compile check of the desktop crate for iOS and Android, and the desktop e2e
suites on macOS, Linux and Windows. `.github/workflows/compat.yml` runs released builds against this one
(their store syncing with this store, their sync client against this relay) nightly and
on PRs that touch sync. `lint:deps` only accepts a shrinking
`.dependency-cruiser-known-violations.json`; after fixing violations, run
`bun run lint:deps:baseline` in that workspace and commit the smaller file.

Mobile runtime checks on this machine (run from `apps/desktop`; port 5173 must be
free because `beforeDevCommand` starts Vite):
- Android: SDK at `/opt/homebrew/share/android-commandlinetools`, AVD `ReadAware_Phone`.
  Gradle needs JDK 21, not 25: `ANDROID_HOME=… ANDROID_SDK_ROOT=… NDK_HOME=$ANDROID_HOME/ndk/28.2.13676358
  JAVA_HOME=/opt/homebrew/opt/openjdk@21 bun run tauri android dev`. Battery: `adb emu power capacity <n>`.
- iOS: `bun run tauri ios dev "iPhone 17 Pro"` (device name, not UDID). Do not run
  `xcodegen`; it churns the committed project. Add new `gen/apple/Sources` files to
  `project.pbxproj` by hand, as with `ExportPickBridge.m`/`BatteryBridge.m`.
