# Understudy

Drive a Tauri app from code: end-to-end tests with Playwright-style locators and
retrying assertions, and a CLI that agents and developers use against a running app.

- **Fast.** Every operation is one loopback HTTP request that runs a page runtime
  inside the webview; an action waits for its element in the page instead of
  polling from outside. Evaluations take well under a millisecond, a screenshot
  about 25 ms (macOS).
- **Never takes focus.** Input is synthesized as DOM events, so the window needs no
  OS focus. Isolated test instances start without activating the app, have no Dock
  icon, open behind other windows and keep rendering at full rate there. Their page
  still reports focus (`document.hasFocus()`), as browser automation emulates it, so
  behavior that waits for the user's attention runs as in front of the user.
- **Code first.** Tests are ordinary `bun test` files that run in parallel, each
  with its own throwaway profile.

It has two halves:

| Part | Where | Role |
| --- | --- | --- |
| `tauri-plugin-understudy` | `crates/tauri-plugin-understudy` | Rust plugin: authenticated loopback endpoint, isolated launches, background rendering, webview captures |
| `understudy` | `packages/understudy` | TypeScript: connections, locators, assertions, isolated launches, test runner and CLI |

## Add it to an app

The plugin evaluates arbitrary scripts on request, so it refuses to compile into a
release build. Put it behind a cargo feature that only debug and test builds enable:

```toml
[features]
understudy = ["dep:tauri-plugin-understudy"]

[dependencies]
tauri-plugin-understudy = { path = "…/crates/tauri-plugin-understudy", optional = true }
```

```rust
let context = tauri::generate_context!();
// Before building: refuse isolated launches under any identity but the one this
// app reserves for tests (None refuses them all).
#[cfg(feature = "understudy")]
tauri_plugin_understudy::validate(context.config(), Some("com.example.app.e2e"))?;

// Skip what is keyed by identity rather than profile, such as a single-instance
// lock, and on macOS do not activate an isolated instance at launch.
#[cfg(target_os = "macos")]
let builder = builder.activate_ignoring_other_apps(!isolated());

#[cfg(feature = "understudy")]
let builder = builder.plugin(
    tauri_plugin_understudy::Builder::new()
        // Optional: quit the way a user does (confirmations, flushing state).
        .on_quit(|app| app.exit(0))
        .build(),
);

// Desktop: build the main window hidden, and unfocused when isolated, then:
#[cfg(all(feature = "understudy", desktop))]
tauri_plugin_understudy::present(&window)?;

/// Whether this is an isolated test instance; false without the feature.
fn isolated() -> bool {
    #[cfg(feature = "understudy")]
    return tauri_plugin_understudy::isolated();
    #[cfg(not(feature = "understudy"))]
    false
}
```

`present` keeps the webview rendering behind other windows; for an isolated instance
it also applies the requested viewport and shows the window behind the others. Do not
restore or save window placement in an isolated instance. On iOS and Android the
plugin registers the same way (keep the optional dependency out of a desktop-only
target table); `present` does not exist there, as the one window fills the screen.

Then describe the app in an `understudy.config.ts` beside it:

```ts
import { defineConfig, launch } from "understudy";

export default defineConfig({
  devIdentifier: "com.example.app.dev", // what the CLI drives by default
  async prepare(log) {
    // Build the binary with the feature and the test identity, start the dev
    // server; return { stop } for anything that must outlive one instance.
    return {};
  },
  // A relative binary resolves against the current directory.
  launch: ({ viewport }) =>
    launch({ binary: "target/e2e/example", identifier: "com.example.app.e2e", viewport }),
  test: { dir: "e2e" },
});
```

## Write tests

```ts
import { afterAll, beforeAll, test } from "bun:test";
import { expect, launch, type LaunchedApp } from "understudy";

let app: LaunchedApp;
beforeAll(async () => {
  app = await launch({
    binary,
    identifier: "com.example.app.e2e",
    seed: async (profile) => {/* write fixtures into profile.dataDir */},
    ready: async (app, timeout) => {/* e.g. wait for a splash screen to go */},
  });
});
afterAll(() => app?.close());

test("saves a note", async () => {
  await app.getByRole("button", { name: "New note" }).click();
  await app.getByLabel("Title").fill("Groceries");
  await expect(app.getByRole("listitem").filter({ hasText: "Groceries" })).toBeVisible();
});
```

`understudy test` calls the config's `prepare` once, sets `UNDERSTUDY_PREPARED=1`
and runs the test files with `bun test --parallel`. Name filters and `bun test`
options pass through: `understudy test notes --parallel=1`.

- `launch()` creates a throwaway profile (`$TMPDIR/understudy-*`) whose `home/` is
  the app's HOME, fills it with `seed`, starts the binary, and resolves once the
  document has loaded and `ready` passed. `close()` quits through the app's quit hook
  and removes the profile. `restart()` quits and starts the app again on the same
  profile, for state that must survive a relaunch, and resolves to the new instance
  (`app = await app.restart()`); the old one then refuses requests with
  `understudy/retired`. `locale: "en-US"` pins the language
  the system reports, so the UI does not follow the host's.
- `App.connect({ identifier })` attaches to a running debug build instead.
- **Locators** are lazy and strict: `getByRole`, `getByText`, `getByLabel`,
  `getByPlaceholder`, `getByTitle`, `getByAltText`, `getByTestId`, `locator(css)`,
  chained, filtered (`filter({ hasText, has, visible })`), indexed (`nth`, `first`,
  `last`), and `frame()` to enter iframes. Queries pierce shadow roots, closed ones
  included, and same-origin frames.
- **Actions** (`click`, `fill`, `press`, `pressSequentially`, `check`, `selectOption`,
  `hover`, `selectText`, …) first wait until the element is visible, enabled, stable and
  not covered, inside its frame or by anything drawn over the frame. Stable means still
  on screen for a frame: a frame's content that a scrolling or animating container
  carries (a paginated reader turning a page) counts as moving. An element that a
  scrolling container clips is scrolled into view first. `click({ button: "right" })`
  opens context menus (`auxclick` and `contextmenu`); Tab and Shift+Tab move focus.
  `selectText({ text })` selects a phrase as a mouse drag would, with the pointer events
  a drag sends; synthetic input cannot make the browser select text itself.
- **Assertions** (`expect(locator).toBeVisible()`, `toHaveText`, `toHaveCount`,
  `toBeInViewport`, `.not`, …) retry until they pass or time out, as does
  `expect(async () => { … }).toPass()` for checks on values rather than elements. Name
  the `bun:test` `expect` differently in files that use both. `toBeVisible` reflects rendering;
  content scrolled or paginated out of view is still visible, so use
  `toBeInViewport` for "on screen".
- `app.snapshot()` prints the ARIA tree with `[ref=eN]` handles; `ref=eN` works as a
  selector until the next snapshot. `app.screenshot()`, `app.evaluate()`,
  `locator.evaluate(fn, arg)` (with the element), `app.invoke(command, args)` (a Tauri
  command, as the frontend calls it), `app.setViewport()` and `app.keyboard` round it out.

Selector strings: `role=button[name="Save"]`, `text=Save`, `text="Exact"`,
`label=…`, `placeholder=…`, `title=…`, `alt=…`, `testid=…`, `ref=e12`, `css=…` or bare
CSS; chain with ` >> `, pick with `nth=0`, enter an iframe with `frame`.

## Phones: iOS simulator and Android emulator

The same API drives a debug build in a simulator or an emulator; nothing appears on
screen. Give tests a device of their own: `IosSimulator.ensure({ name, deviceType })`
creates one on the newest iOS runtime and `boot()` starts it headless;
`AndroidEmulator.start({ sdk, avd, systemImage, device, port })` creates a virtual
device and runs it without a window on its own console port. A mobile build keeps the
app's real identity and has no isolated profiles, so a test resets the app on that
device instead: `uninstall` and `install` on iOS, `clearData` on Android.

```ts
const simulator = await IosSimulator.ensure({ name: "Example E2E", deviceType: "iPhone 17 Pro" });
await simulator.boot();
await simulator.install("…/Example.app");
const app = await launchOnSimulator({ simulator, bundleId: "com.example.app", args: ["-AppleLanguages", "(en)"] });

const emulator = await AndroidEmulator.start({ sdk: { root: androidHome }, avd: "Example_E2E",
  systemImage: "system-images;android-36;google_apis;arm64-v8a", device: "pixel_7", port: 5580 });
await emulator.install("…/app-universal-debug.apk");
const app = await launchOnEmulator({ emulator, packageName: "com.example.app", activity: ".MainActivity" });
```

- A simulated app is a process of the Mac: its endpoint is on the Mac's loopback and
  its data container (`dataContainer(bundleId)`) is a directory there, so fixtures are
  written straight into it. `launchOnSimulator` passes `UNDERSTUDY_SESSION` into the
  container's `tmp/`.
- An emulated app reads its session from `cache/understudy-session.json` through
  `run-as` (debuggable builds), and the endpoint is reached through `adb forward` on
  the same port, which its `Host` check requires. `reverse` lets the app reach a server
  of this computer at its own `localhost`; `copyIntoApp` puts a directory into the
  app's data directory.
- `restart()` ends the process and launches it again with its data; `close()` ends it
  (and on Android removes its forward). `boot()` resolves to whether it booted the
  simulator and `emulator.launched` says whether `start` launched the emulator, so a
  config's `prepare` can return a `stop` that shuts down only a device it started;
  the emulator's `stop` waits until adb no longer lists it.
  Screenshots come from the device (`simctl io screenshot`, `screencap`) and show the
  whole screen, status bar included.

## Drive from a shell

```sh
understudy snapshot                       # the dev build named by devIdentifier
understudy click 'role=button[name="New note"]'
understudy press ControlOrMeta+K
understudy screenshot /tmp/shot.png

understudy launch -- <app arguments>      # an isolated instance; prints its session file
understudy snapshot --session <file>
understudy close --session <file>
```

`launch` hands the instance to a detached supervisor and returns once it is ready.
The supervisor removes the profile when the app exits, and stops what `prepare`
started after the last launched instance of the app is gone. `understudy --help`
lists every command.

## Protocol

The session file (JSON, mode 0600) holds `pid`, `port`, `token`, `identifier`,
`isolated` and, for an isolated instance, its profile `root`. An isolated instance
writes it where `UNDERSTUDY_SESSION` says; otherwise it goes to
`understudy-session.json` in the app's cache directory. It appears once the main
page has loaded and is removed on exit. The endpoint listens on `127.0.0.1` only,
requires `Authorization: Bearer <token>`, and refuses requests with an `Origin`
header or a foreign `Host`.

| Request | Body | Answer |
| --- | --- | --- |
| `GET /v1/session` | | identity, pid, windows, isolation |
| `POST /v1/eval` | `{ expression, window?, timeoutMs? }` | `{ value }`; promises are awaited |
| `POST /v1/screenshot` | `{ window?, format?: "png" \| "jpeg" }` | image bytes (macOS) |
| `POST /v1/window` | `{ window?, size?: { width, height } }` | window geometry |
| `POST /v1/quit` | | 202, then the app's quit hook |

Failures answer `{ error: { code: "understudy/…", message } }`.

An isolated launch sets `UNDERSTUDY_ROOT` (the profile), `UNDERSTUDY_SESSION` and
`UNDERSTUDY_VIEWPORT` (`<width>x<height>`), and points `HOME` (with
`CFFIXED_USER_HOME` on macOS, `XDG_DATA_HOME`/`XDG_CONFIG_HOME`/`XDG_CACHE_HOME` on
Linux) into the profile. `validate` rejects the launch unless all of them stay inside
it, and the plugin checks the data and cache directories Tauri resolved before the
app stores anything.

## Limits

- Debug builds only.
- Synthetic events do not trigger CSS `:hover`, native dialogs or the menu bar; check
  those by hand or with OS-level tools. Tab and Shift+Tab move focus through the
  document's sequential focus order as the browser would, within one document: they
  do not step into or out of frames, and past the last stop focus wraps to the first.
- Desktop screenshots are implemented for macOS. Isolated instances run on macOS and
  Linux and are refused on Windows; so far they have been exercised on macOS only.
- Phones: the iOS simulator and the Android emulator (exercised on Apple silicon with
  an arm64 image), not physical devices. Synthetic input is DOM events there too:
  touch gestures such as swipes are not synthesized.
