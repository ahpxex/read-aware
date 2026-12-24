# 桌面系统集成

这里集中说明开机启动，以及从 Finder / 文件管理器和手机上的其他应用打开书籍的行为。两个开关都涉及
操作系统状态与应用设置，必须报告真实结果，补偿失败不能称为已回滚。

2026-09-13 的隔离 macOS 验收覆盖开机启动注册和 Finder 文件接收。
这不代表 Windows/Linux、真实登录启动或全部安装包场景已验收。

<a id="desktop-startup"></a>
## 开机启动

SET04 owns one device-local, app-identifier-scoped startup registration. The
settings catalog, Agent and plugin path policies stay the public API. No Worker
receives autostart IPC permission or executable/path arguments.

### Commit Boundary

- All KV set, batch, delete and prefix replacement commands use the same SQLite
  mutex. If the general-settings record is affected, parse its strict boolean,
  read native registration, apply and verify it, then commit SQLite.
- Compensate an OS change if either verification or SQLite fails. If compensation
  also fails, reject and log both errors; never claim cross-system atomicity.
- Read status under the same mutex. UI and domain reads use registration status,
  not the old inert stored boolean. Patch other general fields against that
  status so a language change cannot resurrect a stale startup preference.
- A queued actor abort is checked again after the asynchronous native read,
  before persistence. Already dispatched native writes are not falsely cancelled.
- UI submits field intents through the domain. Loading/error status is not an
  unchecked successful read. Commit/focus refreshes discard obsolete results;
  failed writes retain a destructive toast and refresh registration status.

### Dependency Boundary

Use tauri-plugin-autostart's Rust manager with the application identifier, not
the shared product name. An audited Cargo patch to auto-launch corrects its
startup-entry serialization: structured macOS plist, quoted Windows executable,
and escaped Linux Exec arguments. Pure serialization tests must not install real
startup entries. Retain upstream license, origin and patch notes.

The reported boolean describes the application's registration, not a promise
that OS policy will permit the next login launch. Real login, packaged paths, external OS controls and cross-platform behavior
need their own evidence. The isolated macOS registration check is recorded in B04.

<a id="file-associations"></a>
## 文件关联与系统文件接收

SET05 has two separate responsibilities: OS handler registration and acceptance
of files delivered by that handler. Registration and file intake have different platform semantics; verification of
one does not prove the other.

### Intake Boundary

- Cold argv, second-instance argv and RunEvent::Opened (macOS Apple Events, a
  file shared to or opened in the app on iOS, an open or share intent on
  Android) share one native queue. It starts with unknown policy until SQLite preferences are read. No
  unknown/failed read is treated as an empty successful queue.
- A general-preferences commit validates both OS-related booleans. Startup
  registration is applied before SQLite as before. The queue policy is published
  with the durable general-record change, never by a later frontend effect.
- Closing intake clears parked files and changes the batch epoch. Reopening does
  not replay dropped files. Failed saves leave the old policy and queue intact.
- The host checks a drained batch's epoch after file-size preparation and again
  before requesting navigation. Native staging also checks the epoch before any
  import work: a revoke between the frontend check and native dispatch cannot
  admit another import. Admission is the start boundary; an admitted import may
  finish, and disabling is not claimed to roll back its writes or navigation
  already dispatched by the frontend.
- DB then queue is the only nested lock order. No queue lock is held across OS
  startup registration work. Native intake failures use CommandError and logging.
- Manual file picking, drag/drop and readaware:// authentication are separate
  user actions, not gated by this setting.
- iOS copies a shared file into an inbox of the app (`tmp/<bundle id>-Inbox` or
  `Documents/Inbox`). The copy moves to a cache directory on arrival, which every
  launch empties.
- Android hands over a `content://` address without a file name: its provider is
  asked for the name and size (`MainActivity.describeDocument`). A task restored
  from the recent apps comes with the intent it was first started with, which is
  dropped: that book was opened then.

### Platform Registration

#### Phones

Whether the system offers ReadAware for a book depends on the type it gives the
file, not on its extension. The checks in `external_open.rs` hold the lists
together; `e2e/open-with.ts` hands books over from the systems' own Files apps.

- iOS goes by content types alone and knows only EPUB, PDF and the text and
  document formats. `src-tauri/Info.ios.plist` lists the types ReadAware opens and
  declares the others (Kindle, FB2, comics); `tauri.ios.conf.json` empties
  `fileAssociations` for iOS, whose generated list would replace it. macOS keeps
  the list of tauri.conf.json: it goes by the extensions of an entry only as long
  as the entry has no content types.
- Android calls some formats by other names than the registered ones
  (`application/x-cbz`, `text/rtf`) and most Kindle, FB2 and comic files
  `application/octet-stream`. An intent filter of our own beside Tauri's generated
  block takes those, and the book picker lists them too. ReadAware is therefore
  offered for unknown files as well; one that is not a book is refused at import.

#### Linux Ownership And Commit

Use the same `<productName>.desktop` ID generated by Tauri's Linux bundler,
overridden in the user's applications directory. Do not add a second launcher.
Disable automatic bundled book MIME declarations on Linux; preserve the separate
deep-link handler and any non-book MIME types already in the launcher. Accept an
unmarked older launcher only when its Name and generated Exec match this build;
otherwise reject the collision. An owned marker allows later executable moves.
The [pinned tauri-cli 2.11.2 template](https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.11.2/crates/tauri-bundler/src/bundle/linux/freedesktop/main.desktop)
has a bare Exec with no file field code. Accept that exact generated command as
well as the known file-field variants; never arbitrary extra arguments.
AppImage Exec must use the persistent APPIMAGE path, never its temporary mount.
File URLs delivered by `%U` must be decoded with the URL library at native intake.

Install/remove an identifier-owned shared-MIME XML package with `xdg-mime --mode
user`, and refresh both the user's MIME and desktop databases. MIME XML alone does not register
an application: the desktop MimeType list and the user's mimeapps.list must agree.
Modify only this desktop ID in Added/Removed Associations for supported book MIME
types, preserving other applications' order and all Default Applications values.
This also prevents an old Added Association from bypassing the disabled toggle.
Use the existing rust-ini parser with desktop escaping preserved, not regex edits.

Prepare snapshots of the user desktop override, owned XML package and shared
mimeapps.list. Validate ownership and file kinds before writes, apply and read back,
refresh caches, then commit SQLite/intake. Failure restores previous files and
rebuilds derived caches; an observed conflicting edit or failed compensation is
reported, never claimed as rollback. Spawn only xdg-mime, update-mime-database and
update-desktop-database with fixed
arguments, user-mode environment and bounded waits; terminate their process group
and reap on timeout before compensating. No network, shell command construction,
system-directory writes, arbitrary plugin paths, or default-app selection.
DEB/RPM declare those tools' packages as dependencies; AppImage users need them
on the host. Missing tools reject initialization or the setting write explicitly.
An owned launcher clears Hidden/DBusActivatable so stale metadata cannot bypass
its checked Exec path; localized names and unrelated actions remain intact.

Stage-one Linux checks use temporary XDG directories and native command/parse
tests without starting ReadAware. Real desktop managers, app installation/removal,
AppImage integration and full plugin workflows remain stage-three evidence.

#### Windows Ownership And Commit

The shipped Windows installer is NSIS (the release workflow publishes only its
setup.exe). Stop its generated file-association writes: those use generic class
names such as EPUB and overwrite extension defaults. Runtime registration owns
`HKCU/Software/Classes/<bundle identifier>.Book` plus only that ProgID's values in
each extension's OpenWithProgids. The installer must remove this namespace on
uninstall, and use current-user installation. Registration starts on first launch
and reconciles on later launches, so an update or moved executable refreshes its
command while respecting the durable toggle. It does not select a default app.

Prepare a complete value-level change list before touching the registry. Reject
unreadable or foreign-owned targets. Apply and read back every change, notify the
shell, then persist SQLite and publish intake. Any registry or SQLite failure
restores the exact previous values; failed compensation must be reported. Do not
hold the intake queue lock while making OS calls. Compensation only restores a
value still equal to this operation's write, rather than overwriting an observed
external edit. This is compensation, not an OS/SQLite distributed transaction.

Legacy generic NSIS entries may be retired only when their command, icon and
Open-with label match this installation. Restore its recorded previous extension
default only if the current default still names that legacy class. Never touch
UserChoice, another handler's values or an unproven legacy class. Machine-wide
legacy registrations cannot be silently treated as removable by a per-user app;
detect and reject that migration, with the original settings left intact.

- macOS: bundled Info.plist association remains. Toggle only accepts/rejects file
  deliveries; copy must say that macOS association itself is not removed.
- Windows: register/unregister application-owned per-user ProgIDs and
  OpenWithProgids, notify the shell, never edit protected UserChoice or delete
  another application's extension/default data. Default app choice remains OS UI.
- Linux: register/unregister owned desktop/MIME artifacts using user-mode xdg
  tools. Verify results and preserve other handlers/default choices. Account for
  packaged desktop IDs and upgrades so disabling cannot leave a second active
  registration behind. Missing tools/failed commands must reject, not save success.
- Windows/Linux registration and packaging ownership have targeted native tests.
  SET05 is connected pending E2E; intake gating is not represented as equivalent
  to registration/unregistration, and command tests are not desktop UI evidence.

Stage one uses native pure/SQLite tests, isolated XDG commands and controlled IPC only. Stage three must
exercise real cold/warm file opens, enable/disable/re-enable, in-flight revocation,
failure/rollback, isolated identifiers, installed packages and platform handlers.
