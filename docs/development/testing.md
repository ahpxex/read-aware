# 测试分层

ReadAware 的测试按「证明的是哪一层」分开，每层用最便宜但仍然真实的环境。改动选哪层，看它的行为在哪一层才看得到。

| 层 | 证明什么 | 环境 | 命令（仓库根目录或对应 workspace） | 放在哪 |
| --- | --- | --- | --- | --- |
| 单元 | 纯函数、领域规则、存储适配器的契约 | `bun test`，没有 DOM | `bun run test` | 与源码同目录 `*.test.ts`，跨模块的在 `apps/web/tests/` |
| 组件 | 一个控件或视图渲染出的语义、键盘和指针交互 | `bun test` + 每个测试自己的 jsdom 窗口 + Testing Library | `bun run test` | 与组件同目录 `*.test.tsx` |
| Story | 每个 story 能渲染、play 函数通过、axe 无障碍检查零问题，浅色深色各一遍 | Vitest 浏览器模式 + 无头 Chromium | `bun run --cwd apps/web test:stories` | `*.stories.tsx` |
| 集成 | 一条功能流：真实的组件、hook、domain、存储代码和 IPC 层，只有原生端是替身 | `bun test` + jsdom + `installAppDom` | `bun run test` | 与容器组件或 hook 同目录 `*.test.tsx` |
| 阅读器运行时 | foliate 引擎在真实浏览器里的分页、选区和布局 | 无头 Chrome（发布的 macOS/iOS 引擎是 WebKit，对布局敏感的改动仍要在 Tauri 里看） | `bun run --cwd apps/web test:runtime` | `apps/web/tests/runtime/` |
| 端到端 | 真实的桌面应用：SQLite、导入、同步、插件、原生对话框 | Understudy 驱动的隔离 Tauri 实例 | `bun run test:e2e` | `apps/desktop/e2e/`，见[端到端测试](./e2e-testing.md) |

根目录的 `bun run test` 跑所有 workspace 的单元、组件和集成测试。CI 的 `ci` workflow 跑全部这些层（端到端在 macOS）。

## 组件测试：按角色和名称找，用真实的事件操作

`packages/ui/tests/helpers/dom.ts` 的 `installDom()`（应用里经 `@read-aware/ui/testing` 引入）给每个测试装一个独立的 jsdom 窗口，返回：

- `dom.render(node)`：在 `act()` 里渲染；再调一次就是重新渲染。
- `dom.screen`：绑定到这个窗口的 Testing Library 查询（`getByRole`、`findByText`、`queryByLabelText` 等）。
- `dom.user`：绑定到这个窗口的 user-event（`click`、`keyboard("{Shift>}{Delete}{/Shift}")`、`tab()`、`type`）。
- `dom.cleanup()`：卸载、关窗口、恢复被替换的全局对象，放在 `afterEach`。

写法约定：

- 用角色和可访问名称找元素：`dom.screen.getByRole("option", { name: /Sort the novels/ })`。断言「某个东西叫 X」就按名称 X 找它，不读 `aria-label`。只有无障碍查询表达不了的东西（纯视觉的包裹层、定位用的外层）才用 `querySelector`，并注释原因。
- 用户操作用 `dom.user`，它发出浏览器真实的事件序列并移动焦点。只有断言事件本身（例如 `defaultPrevented`）才用 `press`、`click` 这类单事件辅助函数。
- 不要用 Testing Library 全局的 `screen` 和 `userEvent`：每个测试有自己的窗口，全局版本绑的是加载时的 document。
- 出现「not wrapped in act(...)」警告时，让测试等到界面稳定（`wait(ms)`、`findBy…`），不要压掉警告。

jsdom 不做布局：依赖尺寸、滚动、`ResizeObserver` 的行为放到 Story 层或阅读器运行时层测。

## Story 测试

`apps/web/vitest.config.ts` 把 `packages/ui` 和 `apps/web` 的每个 story 放进无头 Chromium，用 Storybook 的 preview（主题、Jotai、Toast、i18n）渲染，跑它的 play 函数，再跑 a11y 插件的 axe 检查。两个项目 `storybook` 和 `storybook-dark` 分别在浅色和深色主题下跑，动效都关掉，检查的是稳定后的画面。

`a11y.test` 设为 `"error"`：对比度不足、缺名称、角色用错、滚动区域键盘无法到达都会让 CI 失败。某个 story 确实需要例外时，在它自己的 `parameters.a11y` 里写明原因。文字颜色 token 的规则见 Storybook 的 Design System/Guidelines/Colors。

play 函数里的 `userEvent` 发出的是合成事件：浏览器不会因此滚动页面或执行其他默认行为，断言要落在应用自己的处理结果上（焦点、状态、DOM）。

## 集成测试：只有原生端是替身

`apps/web/tests/helpers/app-dom.tsx` 的 `installAppDom()` 在组件测试的基础上加上应用外壳给每个界面的东西：Toast 层、英文文案、应用的默认 Jotai store，以及一个原生端替身 `native`（`tests/helpers/native-shell.ts`）。

原生端替身用 Tauri 官方的 `@tauri-apps/api/mocks`，位置在应用的 IPC 层（`platform/ipc`）**之下**，所以它上面的一切和桌面应用里一样：`isTauri()` 为真；失败以 Rust 命令的形式（`{ code, message }`）到达，经真实的 IPC 层变成 `IpcError`，再由 `describeError` 变成本地化文案；原生事件经应用自己的 `listen` 订阅送达。

```tsx
let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(() => app.cleanup());

test("a delete the store refuses keeps the thread and says why", async () => {
  app.native.answer("ai_chat_list", [summary("thread-shelf", "Books by Martin Fowler")]);
  getDefaultStore().set(threadsPaletteOpenAtom, true);
  await app.render(<ThreadsPalette />);
  await app.screen.findByRole("option", { name: /Books by Martin Fowler/ });
  app.native.fail("commit_events", "db/locked", "database is locked");

  await app.user.keyboard("{Shift>}{Delete}{/Shift}");

  // 用应用自己的话说，不是存储的原文。
  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("The local database is busy. Try again in a moment.");
  expect(toast.textContent).not.toContain("database is locked");
});
```

完整的例子见 `apps/web/src/features/agent/components/ThreadsPalette.test.tsx`。

- `native.answer(command, value | (args) => value)`：这个命令此后返回什么，可以是异步函数。
- `native.fail(command, code, message)`：这个命令此后像 Rust 命令一样失败。
- `native.forget(command)`：去掉测试给这个命令的回答。Tauri 事件插件的命令（如 `plugin:event|listen`）默认由替身自己的事件总线处理；测试回答或让它失败（一个被拒绝的监听）后，`forget` 让它回到事件总线。
- `native.calls`、`native.callsTo(command)`：应用调用过的命令和参数（带请求头的调用，如传原始字节的命令，另有 `headers`）；`native.logs`：应用写进原生日志的内容。
- `native.listeners(event)`：应用在这个事件上还活着的监听数，用来断言取消监听。
- `app.emit(event, payload)`：一个原生事件，在 `act()` 里送达。

替身默认什么都不回答。流程调用了测试没有回答的命令时，调用以 `test/unanswered` 失败，`cleanup()` 再让测试失败并列出这些命令：一条流程会产生哪些原生调用，是测试要写明的内容。外壳默认只回答两样东西：本机设备身份（`local_device_get`，每个提交的事件都带着它）和设备本地设置的写入（`set_kv_batch`）。

它不是第二个存储：回答是测试自己的数据，不模拟 `crates/store` 的行为。存储本身由 Rust 测试和端到端测试覆盖。应用的模块状态（默认 Jotai store、domain 缓存）在同一个测试进程里共享，和应用一样，测试自己设置它依赖的状态。

不需要 DOM 的测试直接用 `installNativeShell()`：没有窗口时它装一个只有原生桥（和 `window.setTimeout` 这类计时器）的空窗口，`restore()` 时移除。测试自己搭了窗口的，先把窗口装好再调用它，替身就装在那个窗口上。

### 原生端只有这一个替身

应用的 web 测试要替原生端回答时，一律经原生端替身：组件和集成测试用 `installAppDom()`，不渲染界面的单元测试用 `installNativeShell()`。不要自己往窗口上装 `__TAURI_INTERNALS__`，不要 `spyOn` 或 `mock.module` 替换 `platform/ipc`，也不要直接引入 `@tauri-apps/api/mocks`。这样的替身绕过了 IPC 层的归一化：Rust 端的失败本应经它变成带错误码的 `IpcError`，绕过之后测试可能在真实的错误路径坏掉时照样通过，还会悄悄接受测试本来没想回答的命令。

- 失败用 `native.fail(command, code, message)`，不要手写 `AppError` 或 `{ code, message }` 去抛。
- 断言调用参数用 `native.callsTo(command)`，断言没有调用用 `native.calls`。
- 有状态的回答（当作磁盘的 Map、挂起的 Promise、记录顺序）写成 `native.answer(command, (args) => …)`，可以是异步的。
- 浏览器路径（`isTauri()` 为假）的测试不装替身。

`bun run lint` 里的 `scripts/check-native-stand-ins.ts` 拒绝上面这些手写替身。例外只有本身就是替身或不在 `bun test` 里跑的文件，在脚本的 `ALLOWED` 里写明原因：原生端替身自己、智能体评测用的无头应用（`tests/headless/shell.ts`）、真实浏览器里的阅读器运行时测试（`tests/runtime/harness.ts`）。

## 升级测试：发布过的版本写的库

用户可能从任何一个发布版直接升到当前版本，一次启动跑完中间所有迁移。`crates/store/tests/upgrade/fixtures/<tag>/` 里每个目录是一个发布版用**它自己的代码**写出的库（`library/`：`read-aware.db` 和它引用的 blob 文件）和 `manifest.json`（那个版本通过自己的读接口读回来的内容）。数据覆盖多种格式的书、阅读进度和时长、划线笔记、书签、书单、标签和元数据编辑、AI 对话（含清空和出错的回合）、记忆和画像、设置、插件数据、虚拟书、提醒，以及删除和改过的条目。

| 测试 | 证明什么 | 命令 |
| --- | --- | --- |
| `crates/store/tests/upgrade_fixtures.rs` | 每个 fixture 经 `init_db` 升到当前 schema 后：schema 与新库一致、`integrity_check` 和 `foreign_key_check` 通过；manifest 里的值经 store 的读接口原样读回；桌面首次启动跑的 store 恢复（插件资源、暂存的同步事件、中断的删除和导入清理、封面清扫）和 webview 迁移（画像、未关闭的阅读时段、Jumper 书签、genesis）之后，书和文件都还在；投影等于从事件日志重放的结果（`verify_inner`）；升级后的库能写入，再打开一次不再迁移 | `cargo test -p read-aware-store --test upgrade_fixtures` |
| `apps/cli/tests/upgrade.rs` | `ra` 打开每个旧库：列出的书和 manifest 一致，导出的书文件逐字节等于原文件，能导入新书 | `cargo test -p read-aware-cli --test upgrade` |
| `apps/desktop/src-tauri/src/upgrade_boot_tests.rs` | 桌面壳在 webview 加载前自己跑的恢复（插件更新、用户字体清理）不动旧库里的任何东西，用户字体仍可从自己的文件读出 | `cargo test -p read-aware-desktop --lib the_shell_boots_every_released_library` |
| `apps/desktop/src-tauri/src/storage/backup_upgrade_tests.rs` | 发布版自己的备份管线写的完整备份（`backup.age`）按恢复界面的审阅页做选择后，能恢复进当前版本的库，恢复后与事件日志一致 | `cargo test -p read-aware-desktop --lib full_backups_from_released_builds` |

fixture 由 `crates/store/tests/upgrade/generate.sh <tag> [--backup]` 生成：它把 tag 检出到临时 worktree，在临时数据目录里跑那个版本的存储代码（v0.6.12 起还有它的 `ra init` / `ra import`），然后替换 `fixtures/<tag>/`；`--backup`（v0.6.5 起）再用那个版本的备份管线写出 `backup.age`。每个时代一个生成器（`generators/`）：存储代码还在桌面 crate 里的版本用 `desktop_v0_*.rs`，作为那个版本桌面 crate 的单元测试运行；`crates/store` 时代用 `store_v0_*.rs` 加共用的 `generators/store/`，作为那个版本 store crate 的集成测试运行。生成器不在本仓库编译，只在对应 tag 的检出里编译。

**每个正式版发布后加它的 fixture**（发版流水线里有这一步）：

1. `crates/store/tests/upgrade/generate.sh vX.Y.Z`。`generate.sh` 的 `case` 没有映射这个 tag 时，先加一行；那个版本的 store API 变了、最新的生成器编译不过时，复制一份最新的生成器按新 API 改，旧版本继续用旧的那份。
2. 在 `upgrade_fixtures.rs` 的 `upgrade_fixture_tests!` 里加一行（`every_fixture_directory_is_tested` 会提醒）。
3. 那个版本加了新的数据种类时，在生成器里写入它、在 manifest 里读回它，并在测试里检查它。
4. 跑上面四条命令。升级测试失败说明迁移有问题：加一个新的迁移修正，不要改已发布迁移的效果，也不要改 fixture 去迁就测试。

## 选哪一层

- 控件的语义、键盘、焦点：组件测试，并让它的 story 覆盖各个状态。
- 视觉状态、主题、对比度、布局：story（Story 测试会检查它）。
- 一条功能流跨过 hook、domain 和 IPC 的行为，包括失败时界面怎么说：集成测试。
- 原生端的真实行为（SQLite、导入、同步、文件、插件运行时）：端到端测试。
- 迁移、投影规则或存储格式的改动：升级测试（每个发布版写的库都要升上来）。
