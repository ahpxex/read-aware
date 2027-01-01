# 测试分层

ReadAware 的测试按「证明的是哪一层」分开，每层用最便宜但仍然真实的环境。改动选哪层，看它的行为在哪一层才看得到。

| 层 | 证明什么 | 环境 | 命令（仓库根目录或对应 workspace） | 放在哪 |
| --- | --- | --- | --- | --- |
| 单元 | 纯函数、领域规则、存储适配器的契约 | `bun test`，没有 DOM | `bun run test` | 与源码同目录 `*.test.ts`，跨模块的在 `apps/web/tests/` |
| 组件 | 一个控件或视图渲染出的语义、键盘和指针交互 | `bun test` + 每个测试自己的 jsdom 窗口 + Testing Library | `bun run test` | 与组件同目录 `*.test.tsx` |
| Story | 每个 story 能渲染、play 函数通过、axe 无障碍检查零问题，浅色深色各一遍 | Vitest 浏览器模式 + 无头 Chromium | `bun run --cwd apps/web test:stories` | `*.stories.tsx` |
| 集成 | 一条功能流：真实的组件、hook、domain、存储代码和 IPC 层，只有原生端是替身 | `bun test` + jsdom + `installAppDom` | `bun run test` | 与容器组件或 hook 同目录 `*.test.tsx` |
| 桌面命令 | 一个 Tauri 命令自己的规则：参数、错误码、文件和授权的边界、`rablob` / `raplugin` 的回答 | Rust 测试 + Tauri 的 mock runtime + 临时目录里真实的库，不开窗口 | `cargo test -p read-aware-desktop --lib` | `apps/desktop/src-tauri/src/`，见下文「桌面命令」 |
| 阅读器运行时 | foliate 引擎和整个阅读界面在真实浏览器里的分页、选区、点按和布局 | 无头 Chrome（发布的 macOS/iOS 引擎是 WebKit，对布局敏感的改动仍要在 Tauri 里看） | `bun run --cwd apps/web test:runtime` | `apps/web/tests/runtime/` |
| 端到端 | 真实的桌面应用：SQLite、导入、同步、插件、原生对话框 | Understudy 驱动的隔离 Tauri 实例 | `bun run test:e2e` | `apps/desktop/e2e/`，见[端到端测试](./e2e-testing.md) |
| 形式化模型 | 同步和书中对话的规则本身：几台设备、中继、保存和读者的操作以任何顺序交错、任何一步中断，都不违反不变量 | Quint 写的模型，TLC 穷尽全部状态，不跑产品代码 | `bun run check:models` | `specs/`，见下文「形式化模型」 |
| 性能 | 重的书、几千本的书库下，每个操作的耗时、停顿、掉帧、内存和 CPU 不超过上限 | 同端到端，优化构建，一次一个文件 | `bun run test:e2e:perf` | `apps/desktop/e2e/perf/`，见[性能测试](./performance.md) |
| 混合版本 | 发布过的版本的存储和同步客户端与当前版本在同一个账号上同步 | 发布版自己的代码（tag 的临时 worktree）+ 进程内的中继 | `crates/store/tests/mixed_version/run.sh <tag>`、`apps/relay/compat/run.sh <tag>` | `crates/store/tests/mixed_version/`、`apps/relay/compat/`，见下文「混合版本」 |

根目录的 `bun run test` 跑所有 workspace 的单元、组件和集成测试。每个 workspace 的 `test` 脚本都是 `bun test --parallel --timeout=30000`：每个测试文件在自己的全局对象和模块表里跑，文件之间互不影响，也比逐个跑快。直接敲 `bun test`（不带 `--parallel`）时所有文件共用一个进程，可能看到别的文件留下的状态，只适合跑一个文件。

文件内的测试也不能依赖顺序：每个测试自己设好它依赖的模块状态（默认 Jotai store、会话内的缓存）。`test-order` workflow 每晚用随机顺序把全部测试跑几遍；本机用 `bun run test -- --randomize`，失败时照输出的种子加 `--seed=<n>` 重现。一个模块在一次会话里只初始化一次、测试又需要它「第一次」的状态时，给这个测试单独一个文件（例如 `curated-font-loader.refused-open.test.ts`）。

CI 的 `ci` workflow 跑除形式化模型、混合版本和性能以外的全部这些层（端到端在 macOS、Linux 和 Windows）；性能由 `perf-nightly` workflow 每晚跑；形式化模型由 `models` workflow、混合版本由 `compat` workflow 每晚和改到相应代码的 pull request 上跑。

## 组件测试：按角色和名称找，用真实的事件操作

`packages/ui/tests/helpers/dom.ts` 的 `installDom()`（应用里经 `@read-aware/ui/testing` 引入）给每个测试装一个独立的 jsdom 窗口，返回：

- `dom.render(node)`：在 `act()` 里渲染；再调一次就是重新渲染。
- `dom.screen`：绑定到这个窗口的 Testing Library 查询（`getByRole`、`findByText`、`queryByLabelText` 等）。
- `dom.user`：绑定到这个窗口的 user-event（`click`、`keyboard("{Shift>}{Delete}{/Shift}")`、`tab()`、`type`）。
- `dom.cleanup()`：卸载、关窗口、恢复被替换的全局对象，放在 `afterEach`。

写法约定：

- 用角色和可访问名称找元素：`dom.screen.getByRole("option", { name: /Sort the novels/ })`。断言「某个东西叫 X」就按名称 X 找它，不读 `aria-label`。只有无障碍查询表达不了的东西（纯视觉的包裹层、定位用的外层）才用 `querySelector`，并注释原因。
- 用户操作用 `dom.user`，它发出浏览器真实的事件序列并移动焦点。只有断言事件本身（例如 `defaultPrevented`）才用 `press`、`click` 这类单事件辅助函数。
- 等待用 `findBy…` 或 `tests/helpers/eventually.ts` 的 `eventually(() => expect(…))`，不要睡一段固定的时间再断言。两者的耐心是同一个 `PATIENCE_MS`（15 秒）：条件一成立就往下走，所以它只决定页面真的错了时多久报错，机器忙的时候不会误报。不要给单个等待写更短的 `timeout`。确实要证明「某事没有发生」时才等固定的帧数或毫秒数。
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
- `native.reject(command, message)`：这个命令此后在任何命令代码运行之前被拒绝，带一段纯文本：原生桥丢掉了调用，或 Tauri 插件自己的错误（插件以文本失败）。IPC 层把它报告为 `ipc/unknown`。命令已经执行、只是回复丢了的情形，让函数回答在做完它的事之后 `throw new LostReply(message)`。
- `native.forget(command)`：去掉测试给这个命令的回答。Tauri 事件插件的命令（如 `plugin:event|listen`）默认由替身自己的事件总线处理；测试回答或让它失败（一个被拒绝的监听）后，`forget` 让它回到事件总线。
- `native.calls`、`native.callsTo(command)`：应用调用过的命令和参数（带请求头的调用，如传原始字节的命令，另有 `headers`）；`native.logs`：应用写进原生日志的内容。
- `native.listeners(event)`：应用在这个事件上还活着的监听数，用来断言取消监听。
- `app.emit(event, payload)`：一个原生事件，在 `act()` 里送达。

替身默认什么都不回答。流程调用了测试没有回答的命令时，调用以 `test/unanswered` 失败，`cleanup()` 再让测试失败并列出这些命令：一条流程会产生哪些原生调用，是测试要写明的内容。外壳默认只回答两样东西：本机设备身份（`local_device_get`，每个提交的事件都带着它）和设备本地设置的写入（`set_kv_batch`）。

它不是第二个存储：回答是测试自己的数据，不模拟 `crates/store` 的行为。存储本身由 Rust 测试和端到端测试覆盖。应用的模块状态（默认 Jotai store、domain 缓存）在同一个测试进程里共享，和应用一样，测试自己设置它依赖的状态。

不需要 DOM 的测试直接用 `installNativeShell()`：没有窗口时它装一个只有原生桥（和 `window.setTimeout` 这类计时器）的空窗口，`restore()` 时移除。测试自己搭了窗口的，先把窗口装好再调用它，替身就装在那个窗口上。

### 替身守着原生端的 IPC 契约

替身的回答和失败要是原生端真会发出的。`apps/desktop/src-tauri/ipc-contract.json` 是桌面应用 IPC 契约，由 Rust 命令本身生成：每个注册的命令收什么参数（键名按 Tauri 的规则转成 camelCase，`Option` 参数可以缺省）、成功时回答什么、能不能失败，以及原生端会发出的全部错误码。参数和结果的形状是 JSON Schema（2020-12），由 `schemars` 从 Rust 类型按它们的 serde 属性推出：参数按 serde 反序列化的样子，结果按序列化的样子。每个 `#[tauri::command]` 上方都有 `#[crate::ipc::contract]`（`src-tauri/macros`），调用处理器和契约由同一张命令表（`lib.rs` 的 `ipc_commands!`）生成，所以注册了却不在契约里的命令编译不过。错误码由 `src-tauri/src/ipc_error_codes.rs` 从 desktop 和 `crates/store` 的源码里读出：`CommandError` 的错误码写成字面量或 `const`。

替身（`tests/helpers/native-contract.ts`）拿这份契约检查测试和应用两边：

- 回答、失败或拒绝一个桌面应用没有注册的命令，当场抛错，并给出相近的命令名。
- `answer` 的值不是这个命令会回答的形状，当场抛错，指出哪个字段：缺了原生端总会发的字段、多了它从不发的字段、类型或取值不对。函数回答在每次调用时检查，问题在 `restore()` 时让测试失败。回答经 JSON 往返后才交给应用，和走原生桥一样（原始字节的命令是 `ArrayBuffer`）。
- `fail` 一个不返回 `Result` 的命令，或用一个原生端不会发出的错误码，当场抛错。函数回答抛出的也必须是 `{ code, message }`（错误码同样要是原生端会发的）或 `LostReply`。
- 应用每次调用的参数都按命令读取的形状检查：缺少命令要求的参数、多出命令不读的键、类型不对，都在 `restore()` 时让测试失败，并指出调用和字段。
- Tauri 插件的命令（`plugin:…`）不在契约里，不检查；它们以文本失败，用 `reject`。

`tests/fixtures/native-rows.ts` 给出常用的完整行（如 `libraryBookRow(id, patch)`），测试只改它关心的字段。契约里形状真正宽松的地方来自 Rust 本身：类型是 `serde_json::Value` 或 `RawValue` 的字段（例如书的阅读位置 `progress`、事件的 `payload`、批注的 `range`、后台任务的 `plan` 和 `state`）收什么都行，这时由回答它的测试负责给出合理的值。

改了命令的签名、它收发的类型或错误码之后，重新生成契约，再跑 web 测试：

```sh
READAWARE_WRITE_IPC_CONTRACT=1 cargo test -p read-aware-desktop --lib ipc::
cd apps/web && bun test
```

`cargo test -p read-aware-desktop` 在提交的契约过期时失败，所以 CI 在 macOS、Linux 和 Windows 上都检查它。同一个命令按平台编译的不同实现（`#[cfg(target_os = …)]`）必须收同样的参数、回答同样的类型（桩实现回答 `Ok` 的空值），这样各平台生成的契约一致；iOS 和 Android 的实现在 CI 里只编译不测试，由一个读源码的测试检查。`bun run lint` 里的 `scripts/check-native-error-codes.ts` 检查契约里的每个错误码都在 `packages/core/src/errors.ts` 的 `NATIVE_ERROR_CODES` 里声明，反过来也一样。

### 原生端只有这一个替身

应用的 web 测试要替原生端回答时，一律经原生端替身：组件和集成测试用 `installAppDom()`，不渲染界面的单元测试用 `installNativeShell()`。不要自己往窗口上装 `__TAURI_INTERNALS__`，不要 `spyOn` 或 `mock.module` 替换 `platform/ipc`，也不要直接引入 `@tauri-apps/api/mocks`。这样的替身绕过了 IPC 层的归一化：Rust 端的失败本应经它变成带错误码的 `IpcError`，绕过之后测试可能在真实的错误路径坏掉时照样通过，还会悄悄接受测试本来没想回答的命令。

- 失败用 `native.fail(command, code, message)`，不要手写 `AppError` 去抛；原生桥或插件的文本失败用 `native.reject(command, message)`。
- 断言调用参数用 `native.callsTo(command)`，断言没有调用用 `native.calls`。
- 有状态的回答（当作磁盘的 Map、挂起的 Promise、记录顺序）写成 `native.answer(command, (args) => …)`，可以是异步的。
- 浏览器路径（`isTauri()` 为假）的测试不装替身。

`bun run lint` 里的 `scripts/check-native-stand-ins.ts` 拒绝上面这些手写替身。例外只有本身就是替身或不在 `bun test` 里跑的文件，在脚本的 `ALLOWED` 里写明原因：原生端替身自己、智能体评测用的无头应用（`tests/headless/shell.ts`）、真实浏览器里的阅读器运行时测试（`tests/runtime/harness.ts`）。

### 同步界面：真实的中继，同步存储是替身

账户页、Data & Sync、标题栏的同步标记这类界面，集成测试让应用自己的调度器、同步引擎和中继客户端照常运行，不替换它们，也不直接设置调度器的状态。替身只在两条边界上：

- `tests/helpers/sync-relay.ts` 的 `installRelay(config)` 把中继自己的路由（`apps/relay`，经 `apps/relay/test/harness.ts` 跑在 bun:sqlite 上的真实 SQL）装在 `fetch` 后面。账户、套餐、设备列表、邮箱里的事件、被登出的会话收到的 401、满了的配额，都是中继自己的回答；`config` 可以收紧它的限额（如 `maxAccountEvents`）。中继以外的请求让测试失败。进程内的路由给不了的由测试在应用和中继之间的线路（`relay.network`，一个 `FaultyNetwork`）上说明：`network.inject(route, fault)` 是断网、服务器出错或限流、别的服务占了这个地址（`html`），或网络把请求重定向到它的登录页（`sign-in-page`）；`network.hold(route)` 让一个请求停在路上，测试借此看到运行到一半的同步；`network.exchanges(route)` 是应用发过的请求和结果。`ring()` 是另一台设备写入后响起的门铃。`peer(email)` 是同一账户的另一台设备，它经中继的 HTTP 接口设置口令、推送加密事件、登出设备。
- `tests/helpers/sync-device.ts` 的 `installSyncDevice(app.native)` 有状态地回答同步用到的原生命令：同步档案、凭据、游标、待发送的事件，以及收到的远端事件（`applied`）。`signedInAs(peer, session)` 让这台设备像上次启动时那样已登录，`boot()` 启动调度器，`stop()` 停下并等正在跑的同步结束。

WebDAV 后端的界面同理：`tests/helpers/webdav-server.ts` 的 `installWebdavServer(app.native, account)` 回答 HTTP 插件的 IPC 命令，背后是插件自带的内存 WebDAV 服务器加上账户的 Basic 认证；`changePassword`、`outage` 和 `peer` 分别是改密码、服务器不可达或报错、同一文件夹里的另一台设备。

测试结束时先 `relay.network.releaseHolds()`，再 `device.stop()`，最后 `relay.restore()`：一个没放行的请求会让设备停不下来。例子见 `apps/web/src/features/settings/sections/AccountPanel.integration.test.tsx` 和 `SyncGroup.integration.test.tsx`。

## 阅读界面：真实的引擎、真实的书、浏览器自己的输入

`FoliateReaderView` 的行为大多要有布局才看得到：点在哪一句上、选区的菜单、翻页、缩放、标注的绘制。这些在运行时层的 `reader-view` 套件里测（`apps/web/tests/runtime/reader-view/`），不在 jsdom 里替引擎写替身。套件照工作区的方式挂载 `FoliateReaderView`，引擎、书文件、hook 和 domain 代码都是真的，只有原生端由 `installNativeShell()` 回答。

- 每种设备是一个 iframe（`reader-view.html?device=`）：`desktop`、`touch`（安卓手机）和 `ios`。阅读器启动时读一次指针类型和平台，所以一项测试属于哪种设备由 `cases.ts` 里它所在的列表决定。
- `openReader(…)`（`reader.tsx`）打开一本书，返回 `reader`：`inPage(id)` 是书页里的元素，`told` 是阅读器告诉工作区的一切（位置、章节、是否结束），`set(props)` 像工作区那样改属性。书在 `books.ts` 里现造，`marks.ts` 的 `storeKeepsMarks` 是保存标注的存储。
- 输入用 `input.ts` 的 `mouse`（含滚轮）、`finger` 和 `keys`：运行脚本经 DevTools 协议（`scripts/chrome-input.ts`）让 Chrome 自己发出，因此选中文字、双击、长按和 iframe 之间的焦点都和真实操作一样。不要在这里派发合成的鼠标或触摸事件。
- 等某件事发生用 `until(check)`；证明某件事**没有**发生才用 `quiet()`，它比阅读器自己的延时（双击保护 250 毫秒）长。

只跑一部分（在 `apps/web` 里）：

```bash
bun run test:runtime reader-view                 # 只跑这个套件
bun run test:runtime reader-view --only=highlight  # 名称里含这个词的测试
```

页面上方的控件（目录、外观、更多、注释卡、图片查看器）不依赖引擎的布局，用组件或集成测试；例子见 `ReaderShellOverlay.controls.integration.test.tsx`。

## 阅读排版：任何书、任何设置、任何窗口

阅读器的排版是一组规则（行长、页边距、标题贴近正文、中文和字母文字各自的行距与断行），不是某一页的样子，所以用 fast-check 随机生成输入，检查规则在每一页上都成立。两层共用 `apps/web/tests/helpers/reader-typography-arbitrary.ts` 生成的设置、窗口和文字（拉丁、西里尔、希腊、中文、日文、韩文、阿拉伯文、泰文）：

- `src/features/settings/lib/reader-typography.property.test.ts` 检查计算本身，不需要浏览器：每行的字数不随字号和窗口变；页边距选得越窄，行不会越短；双页的左、中、右留白相等；从预设切到精确数值时页面不动；一页不会同时被当作中文和字母文字；字体名不会改变别的样式。默认每条 1000 个输入。
- 运行时套件 `typography-fuzz`（`tests/runtime/reader-typography-fuzz.ts`）在真实浏览器里排随机的书页：随机的标题、段落、引文、列表、图、代码，加上出版社样式表里常见的写法（固定页宽、改根字号、强制行高、标题没有间距等），经真实的分页器排好后量出来：正文的字号和行长、文字与页眉页脚对齐、没有东西伸出栏外、段落拆页时两边至少两行、标题离自己的正文比离上文近、图注贴着图。默认 80 页，外加 300 个古怪的字体名。
- 运行时套件 `mark-lines`（`tests/runtime/reader-mark-lines.ts`）给随机的书页（任意内置字体、字号、行距和文字，中文和日文还有竖排）画上下划线和笔记虚线，按字形的墨迹而不是行框来量：线不碰自己标的字，也不碰下一行的字，笔记虚线与重叠的下划线分得开，点线就是点标注。泰文和阿拉伯文没有内置字体，只按行框量。默认 60 页。WebKit 里的竖排由 `marks.e2e.ts` 验证。

跑得更久，或重现一次失败（在 `apps/web` 里）：

```sh
TYPOGRAPHY_CASES=100000 bun test src/features/settings/lib/reader-typography.property.test.ts
TYPOGRAPHY_SEED=7 bun test src/features/settings/lib/reader-typography.property.test.ts
bun run test:runtime typography-fuzz --cases=2000 --seed=7
```

失败时打印种子和收缩后的最小输入：在根因处修复，再把它写成 `reader-css.test.ts` 或 `custom-typography` 套件里的固定用例。`reader-typography` workflow 每晚用新种子跑得更久。

两条规则有写明的例外：恰好三行的段落，浏览器会拆成两行和一行；「标题不单独留在页尾」只在浏览器自己做得到时检查。Chrome 做得到，macOS 和 iOS 用的 WebKit 在标题后面是多行段落时做不到，标题偶尔会落在页尾。所以这个套件通过不代表 WebKit 里没有这种情况。

## 乱书：文件不合规的书，从头翻到尾

很多书并不守自己的格式：章节文件缺失、损坏或改了名，不是合法的 XML，样式表把正文移出页面、固定高度或塞进一行。这些测试随机造这样的书，用应用自己的解析器和引擎打开，一页一页翻到最后，再翻回第一页。对任何书都要成立的是：

- 翻一页，页面就会动，或者告诉读者书到头了；不会卡住、报错、没有回应，也不会把同一页翻出两次；
- 阅读顺序里的每一章都经过；不会连着几页空白；
- 书里的每段文字，首字和末字都在某一页上看得见。

检查的是屏幕上看得到的内容，不是引擎自己报告的位置。共用的部分在 `apps/web/tests/helpers`：`messy-book.ts` 造书（文件、包、样式和内容各有哪些毛病都列在这里），`messy-book-arbitrary.ts` 随机组合，`book-walk.ts` 翻书。三处用它们：

- 运行时套件 `messy-kinds` 把每种毛病单独放进一本书，用三种阅读模式各读一遍，再读一遍 `known-messy-books.ts` 里曾经读不通的书；`messy-books` 随机组合毛病、模式和窗口，默认 64 本。
- 其余十几种格式（PDF、MOBI、AZW3、FB2、CBZ、CBR、CBT、DOCX、ODT、RTF、Markdown、HTML、TXT）各有一张毛病表，在 `messy-format.ts` 说明的 `messy-pdf.ts`、`messy-palm.ts` 等文件里。套件 `messy-format-kinds` 把每种毛病单独试一遍，再读一遍 `known-messy-files.ts`；`messy-files` 随机组合毛病，一半的文件还会被截断、改掉或删掉一段字节，默认 96 个。字节坏了的文件可以打不开，但要马上说出来；打开了，就要能翻到头。
- `apps/desktop/e2e/messy-books.e2e.ts` 和 `messy-formats.e2e.ts` 在真实的应用里导入并读完其中一批：那里是 WebKit，书由原生端读出。
- `scripts/run-corpus-probe.ts --walk` 用同样的规则读一个文件夹里的真书，不进 CI。

跑得更久，或重现一次失败（在 `apps/web` 里）：

```sh
bun run test:runtime messy-books --cases=250
bun run test:runtime messy-books --seed=7
bun run test:runtime messy-kinds --only=known
bun run test:runtime messy-format-kinds --only="pdf lostPage"   # 一种格式的一种毛病
bun run test:runtime messy-files --only=mobi --cases=200         # 一种格式的随机文件
bun scripts/run-corpus-probe.ts ~/Books --walk 600   # 每本书每种模式最多读多少秒
```

失败时打印种子和收缩后的书：在根因处修复，再把那本书写进 `known-messy-books.ts`（EPUB）或 `known-messy-files.ts`。遇到新的一类毛病，在 `messy-book.ts` 或那种格式的表里加一种，它会同时进入固定和随机的测试。`reader-typography` workflow 每晚用新种子跑得更久。

## Agent 的工具：模型怎么调都成立的规则

工具的参数由模型写，什么都可能写出来：不存在的书、空白的名字、别的会话的编号、撑到上限的长文。所以除了每个工具自己的单元测试，还有三层覆盖全部工具，新工具一注册就在里面（在 `packages/agent/src/tools`）：

- `tool-calls.property.test.ts`：按每个工具声明的 schema 用 fast-check 生成参数，一半像模型写的，一半没人会那样写，在内存里的一座小书库上执行（`testing/tool-world.ts`、`testing/tool-arguments.ts`）。对任何参数都要成立的是：失败说的是原因而不是代码崩溃；失败、被读者拒绝、回答已被停下时什么都没改；不经读者同意不删东西；书内会话不说出没读到的情节；不存在的编号报错，不当作「没有结果」；确认卡片上不出现内部编号；回答是完整的 JSON、不超过长度上限、不切断半个字符。书内会话里，「这本书」的各种叫法（`current`、`当前` 等）和省略不写是同一个意思。
- `paged-answers.property.test.ts`：分页的回答一页页翻到底，每样东西恰好出现一次，正文逐字拼回原文。
- `tool-surface.test.ts`：每个工具有一次正常调用，回答读得懂、长度有限。

```sh
AGENT_TOOL_CASES=2000 bun test --timeout=600000 src/tools/tool-calls.property.test.ts
AGENT_PAGES_CASES=2000 AGENT_TOOL_SEED=7 bun test --timeout=600000 src/tools/paged-answers.property.test.ts
```

默认每个工具 40 个输入，`models` workflow 每晚用新种子跑得更久。失败时打印种子和收缩后的调用：在根因处修复，再写成那个工具自己测试里的固定用例。

内存里的宿主证明不了应用自己的存储、阅读器和对话框，那由 `apps/desktop/e2e/agent-tools.e2e.ts` 负责：它在运行中的应用里把每个工具都调一遍，最后一个用例核对没有漏掉的。新工具要在那里加一次调用，或者写明由哪个文件运行。

## 桌面命令：真实的 IPC 和库，没有窗口

`apps/desktop/src-tauri/src/test_shell.rs` 的 `Shell` 在 Tauri 的 mock runtime 上启动桌面壳：同样的 managed state，数据目录是测试自己的临时目录，库由 `init_db` 打开。命令经 Tauri 自己的 IPC 调用，所以测试看到的就是 webview 看到的：参数名、请求头、原始字节，失败是 `{ code, message }`。它不打开窗口、系统对话框，也不碰用户的目录。

- `shell.call(command, args)` 回答 JSON，`shell.bytes(…)` 回答原始字节，`shell.refused(…)` 回答错误码。
- 请求体是字节的命令用 `shell.send(carrier, …)`，对 `CARRIERS` 里的两种都跑：桌面传原始字节，Android 的 WebView 拿不到 POST body，Tauri 在那里改传 JSON 数字数组。命令用 `ipc::body_bytes` 读请求体，两种都收。
- `shell.get(path)` 是 `rablob://localhost/<path>` 的回答；`shell.import(name, bytes)` 导入一本书；`shell.user_file(name, bytes)` 是应用目录之外的用户文件。
- 命令要对 runtime 泛型（`app: tauri::AppHandle<R>`）才能登记进 `Shell` 的 handler。只有窗口系统能回答的（托盘、系统对话框、退出进程）留给端到端测试，把其中的规则提成不碰窗口的函数来测。

只转发给 `crates/store` 函数的薄命令不需要这样的测试：规则在 store 里测，命令的参数和类型由 IPC 契约检查。

## 升级测试：发布过的版本写的库

用户可能从任何一个发布版直接升到当前版本，一次启动跑完中间所有迁移。`crates/store/tests/upgrade/fixtures/<tag>/` 里每个目录是一个发布版用**它自己的代码**写出的库（`library/`：`read-aware.db` 和它引用的 blob 文件）和 `manifest.json`（那个版本通过自己的读接口读回来的内容）。数据覆盖多种格式的书、阅读进度和时长、划线笔记、书签、书单、标签和元数据编辑、AI 对话（含清空和出错的回合）、记忆和画像、设置、插件数据、虚拟书、提醒，以及删除和改过的条目。

| 测试 | 证明什么 | 命令 |
| --- | --- | --- |
| `crates/store/tests/upgrade_fixtures.rs` | 每个 fixture 经 `init_db` 升到当前 schema 后：schema 与新库一致、`integrity_check` 和 `foreign_key_check` 通过；manifest 里的值经 store 的读接口原样读回；桌面首次启动跑的 store 恢复（插件资源、暂存的同步事件、中断的删除和导入清理、封面清扫）和 webview 迁移（画像、未关闭的阅读时段、Jumper 书签、genesis）之后，书和文件都还在；投影等于从事件日志重放的结果（`verify_inner`），且发布版聊天的呈现（渲染片段、显示顺序、失败回合占位、会话的活动时间，从 fixture 库本身读出）在升级、首次启动补做的重放和重建之后原样保留；升级后的库能写入，再打开一次不再迁移 | `cargo test -p read-aware-store --test upgrade_fixtures` |
| `apps/cli/tests/upgrade.rs` | `ra` 打开每个旧库：列出的书和 manifest 一致，导出的书文件逐字节等于原文件，能导入新书 | `cargo test -p read-aware-cli --test upgrade` |
| `apps/desktop/src-tauri/src/upgrade_boot_tests.rs` | 桌面壳在 webview 加载前自己跑的恢复（插件更新、用户字体清理）不动旧库里的任何东西，用户字体仍可从自己的文件读出 | `cargo test -p read-aware-desktop --lib the_shell_boots_every_released_library` |
| `apps/desktop/src-tauri/src/storage/backup_upgrade_tests.rs` | 发布版自己的备份管线写的完整备份（`backup.age`）按恢复界面的审阅页做选择后，能恢复进当前版本的库，恢复后与事件日志一致 | `cargo test -p read-aware-desktop --lib full_backups_from_released_builds` |

fixture 由 `crates/store/tests/upgrade/generate.sh <tag> [--backup]` 生成：它把 tag 检出到临时 worktree，在临时数据目录里跑那个版本的存储代码（v0.6.12 起还有它的 `ra init` / `ra import`），然后替换 `fixtures/<tag>/`；`--backup`（v0.6.5 起）再用那个版本的备份管线写出 `backup.age`。每个时代一个生成器（`generators/`）：存储代码还在桌面 crate 里的版本用 `desktop_v0_*.rs`，作为那个版本桌面 crate 的单元测试运行；`crates/store` 时代用 `store_v0_*.rs` 加共用的 `generators/store/`，作为那个版本 store crate 的集成测试运行。生成器不在本仓库编译，只在对应 tag 的检出里编译。

`fixtures/v0.6.5/restored/` 是另一种起点：v0.6.5 用自己的恢复代码把 `backup.age` 恢复进改动过的同一个库之后的数据库。v0.6.3–v0.6.10 把一次恢复记成 `backup.restoreChunk` / `backup.restored` 事件，这些事件至今会重放、会经同步到达。它由 `generate.sh v0.6.5 --restored` 生成（重新生成整个 fixture 会删掉它，要再跑一次），由 `crates/store/src/storage/backup_restore_facts_tests.rs` 使用：升级、重放、任意到达顺序、残缺或损坏的恢复都在那里测。

**每个正式版发布后加它的 fixture**（发版流水线里有这一步）：

1. `crates/store/tests/upgrade/generate.sh vX.Y.Z`。`generate.sh` 的 `case` 没有映射这个 tag 时，先加一行；那个版本的 store API 变了、最新的生成器编译不过时，复制一份最新的生成器按新 API 改，旧版本继续用旧的那份。
2. 在 `upgrade_fixtures.rs` 的 `upgrade_fixture_tests!` 里加一行（`every_fixture_directory_is_tested` 会提醒）。
3. 那个版本加了新的数据种类时，在生成器里写入它、在 manifest 里读回它，并在测试里检查它。
4. 跑上面四条命令。升级测试失败说明迁移有问题：加一个新的迁移修正，不要改已发布迁移的效果，也不要改 fixture 去迁就测试。

## 混合版本：发布过的版本和当前版本一起同步

用户一台一台地更新设备，所有装着的应用都连同一个已部署的中继，所以当前版本要和已经发出去的版本一起工作。升级测试证明旧库能升上来；这里证明的是升级之前和之后的同步。

| 测试 | 证明什么 | 命令 |
| --- | --- | --- |
| `crates/store/tests/mixed_version/` | 发布版**自己的**存储代码（从 tag 的临时 worktree 编译，从那个版本的升级 fixture 库出发）和当前版本的存储在同一个账号上同步：当前版本写的每个事件，旧版本拉取时都不会卡住，投影始终等于它自己日志的重放，不认识的事件进休眠（v0.7.1 起）或被跳过；并发编辑之后旧设备更新（当前版本打开它的库，刚打开时投影就要等于重放），补齐后两边日志相同、没有休眠事件、每张领域投影（`apply::DIFF_SPECS`）一致，并发编辑的结果符合[同步引擎](../architecture/sync-engine.md)写明的规则 | `crates/store/tests/mixed_version/run.sh <tag>` |
| `apps/relay/compat/` | 发布版**自己的** web 同步客户端（`relay-client.ts`、`connect.ts`、`sync-engine.ts` 和它 `sync-test-kit.ts` 里的假设备）连进程内的中继（`test/harness.ts` 的 `makeRelay`），旁边还有一台当前版本的设备：两个方向设置和打开密码、两个方向的事件分页、整块和分片的文件、删除文件、发布和恢复检查点（另一个 schema 的设备不采用它）、换账号后的核对、账号和额度、门铃票据、设备列表、退出登录，以及超过一条记录上限的事件 | `apps/relay/compat/run.sh <tag> [<中继的 ref>]` |

两组测试都要在仓库里先 `bun install`（客户端那组）或有 Rust 工具链（存储那组）；脚本自己建临时 worktree、装那个版本的依赖，结束时删掉。

- **存储的回合**写在 `scenario.rs` 开头：旧设备推送它的库；新设备导入并拉取旧历史；旧设备离线写入（删除、标签、设置）；新设备写只有新版本才写的内容（系列元数据、评分、剧透保护、提醒、阅读时段、出错的聊天回合和中断的工具调用、菜单与设置、`weightMax` 为空的字体），旧设备拉取，**这一步不许卡住**；新设备再与旧设备的离线写入并发编辑（合并进已删除的书、在被合并掉的副本上划线、两边一起把标签加过上限），旧设备写入后拉取；最后旧设备更新、两边收敛。旧设备一侧（`old_device.rs`）在旧版本的 checkout 里编译；每个存储 API 时代一个入口文件（`old_v0_6.rs`、`old_v0_7_0.rs`、`old_v0_7.rs`），`run.sh` 的 `case` 按 tag 选。新设备一侧是 `crates/store/tests/mixed_version_sync.rs`，它的回合标了 `#[ignore]`，只在 `run.sh` 里跑。插件文档是设备本地的行，不经同步，不在这里。
- **旧版本自己的规则**：同一个版本的两台设备也会遇到的拉取停顿，写在该时代入口文件的 `ALLOWED_STALLS` 里并说明原因，更新后自然恢复。目前有两条：v0.7.0 应用标签事件时自己检查每本书 64 个标签的上限，两台设备一起加过上限时它的拉取停在 `library/too-many-tags`；v0.6.12 和 v0.7.0 要求划线范围里的书和事件的书一致，在被合并掉的副本上写的划线改到保留的书上之后，它们的拉取停在 `annotations/invalid-input`。v0.7.1 起，应用不了的事件进休眠，拉取不再停住，更新后唤醒。别为了让测试过而往这里加东西：只有旧版本两台设备之间也会发生、并且更新后能恢复的才算。
- **设计如此的差异**：聊天的呈现（`parts_json`、出错回合的说明和错误码）是设备本地的，不进事件，所以永远不会到另一台设备（`assert_presentation_stays_home`）；在本机它跨过每次重放保留（[本地数据与持久化](../architecture/data-model.md#写入重建和故障)）；早于 v0.7.1 的客户端不认识 v2 的事件引用记录（超过 64 KiB 的事件），遇到它会明确报错，不合并半个事件，更新后从同一个位置继续（`client-relay.compat.ts` 的最后一个测试）。
- **客户端组**按导出的函数判断一个版本有什么（`listDevices`、`latestSnapshot`、`openEventEnvelope`），所以同一个文件跑所有版本。v0.5.0 还没有 `sync-test-kit.ts`（v0.5.1 才有），`run.sh` 给它放 v0.5.1 的那份（本地存储接口相同）。不带环境变量直接跑 `bun test ./compat/client-relay.compat.ts`（在 `apps/relay`）就是当前客户端连当前中继。
- **已部署的中继**：`ci` 在 `main` 的提交上通过后，`relay` workflow 先执行 D1 迁移再部署中继，所以线上的中继是 `main` 上最近一个通过 `ci` 的提交。`compat` workflow 里 `client: current` 那一行连的是上一个发布版的中继：`ci` 没通过、部署失败或回滚之后，线上还是旧中继，当前客户端也要能用。每次发版后改成新的版本。

失败怎么修：存储组失败说明当前版本的迁移、投影规则或事件读不进旧版本的数据，在当前版本修（加迁移、改应用规则），不改发布版的代码，也不改 fixture；客户端组失败说明中继会弄坏已经装着的应用，修中继，保持对旧客户端兼容，永远不改旧客户端。

**每个正式版发布后**（发版流水线里有这一步，在加升级 fixture 之后）：

1. 把 tag 加进 `.github/workflows/compat.yml` 的 `store` 列表（存储时代，v0.6.11 起）和 `client` 列表。`bun run lint` 里的 `scripts/check-compat-matrix.ts` 要求每个有升级 fixture 的版本都在这两个列表里，所以漏了会报。
2. `crates/store/tests/mixed_version/run.sh vX.Y.Z` 和 `apps/relay/compat/run.sh vX.Y.Z`。`run.sh` 的 `case` 没有映射这个 tag 时先加一行；这个版本的存储 API 变了、最新的入口文件编译不过时，复制一份最新的入口文件按新 API 改，旧版本继续用旧的那份。
3. 这个版本开始写新的事件种类或新的字段时，在 `mixed_version_sync.rs` 的 R4（只有新版本才写的内容）里写它，下一个版本的矩阵就会检查旧版本读它。

## 模糊测试：读不可信书文件的原生代码

导入的书、书里的图片、Kobo 的数据库都是别人的文件。`crates/store/fuzz` 是一组 cargo-fuzz（libFuzzer）目标，给 `crates/store` 里读这些文件的代码喂变异出来的输入：

| 目标 | 读什么 |
| --- | --- |
| `book_archive` | EPUB/CBZ 的 ZIP 条目（`book_archive.rs`） |
| `palm_book` | MOBI/AZW3 的记录、PalmDOC 与 HUFF/CDIC 解压、嵌入字体（`palm_book.rs`） |
| `epub_metadata`、`mobi_metadata`、`fb2_metadata`、`comic_metadata`、`office_metadata`、`pdf_metadata` | 各格式的元数据与封面提取（PDF 只在 macOS 上有原生代码可测） |
| `covers` | 封面的解码、缩放与规范化（`covers.rs`） |
| `kobo_annotations` | Kobo 的 `KoboReader.sqlite` |
| `book_text` | 书的派生文本：写入、读取、章节、搜索和预筛 |
| `import` | 从原始字节开始的整条导入：格式嗅探、元数据、封面、`import_book` |
| `metadata_text` | 元数据字段的清洗与上限 |

输入的第一个字节决定读法：偶数是原样的文件，种子就是仓库里真实的样例（`seeds/<目标>/`）；奇数是一段结构化描述，目标据此造出会撒谎的容器（ZIP 的大小和 CRC、Palm 数据库的记录表、PNG 的尺寸、SQLite 的表结构），覆盖原样变异很难碰到的情况。除了不崩溃，目标还检查：每次读取用不超过 5 秒的 CPU 时间（要读穿整个大文件的，按文件大小放宽）；字段值不超过投影器接受的上限；能往返的数据往返一致（存进去的 ZIP 条目、PalmDOC 压缩的文本、嵌入字体读回来不变）；同样的输入读两遍结果相同。时间、内存和单次分配的上限由 libFuzzer 的参数兜底。

运行（需要 nightly，`crates/store/fuzz/rust-toolchain.toml` 钉住了版本）：

```sh
cargo install cargo-fuzz --locked --version 0.13.2
cd crates/store/fuzz
cargo fuzz build
mkdir -p corpus/epub_metadata
cargo fuzz run epub_metadata corpus/epub_metadata seeds/epub_metadata -- \
  -max_total_time=600 -timeout=30 -rss_limit_mb=4096 -malloc_limit_mb=2048
```

`corpus/`、`artifacts/` 和 `target/` 不进 git。发现的输入落在 `artifacts/<目标>/`：

- 重放：`cargo fuzz run <目标> artifacts/<目标>/crash-…`；缩小：`cargo fuzz tmin <目标> artifacts/<目标>/crash-…`。
- 结构化输入要变成具体文件时，设 `READ_AWARE_FUZZ_DUMP=<目录>` 重放一遍，目标会把它造出的文件写到那里。
- 在根上修，然后把输入留成回归测试，用稳定版跟 `cargo test -p read-aware-store` 一起跑：小文件放进 `crates/store/src/fuzz_cases/<读取器>/`（`epub`、`mobi`、`fb2`、`cbz`、`docx`、`odt`、`archive`、`palm`、`cover`、`kobo`、`sniff`），由 `src/fuzz_regressions.rs` 在限定时间内重放；太大而不便入库的输入（嵌套十万层的文档、膨胀到几百兆的条目）在被修模块的测试里生成，用 `fuzz_regressions::finishes_within` 限时。

CI 的 `fuzz` workflow（`.github/workflows/fuzz.yml`）每晚在 main 上让每个目标从种子跑一分钟，发现的输入作为 artifact 保留；改到 `crates/store` 的 pull request 只构建这些目标。回归测试已经在 `ci` workflow 的原生测试里跑，所以修过的问题复发时，失败在引入它的 pull request 上。

## 存储的同步模型测试：随机设备与投递顺序

`crates/store/src/storage/sync_model_tests.rs` 用 proptest 随机生成 2 到 4 台设备，
每台有自己的存储，经应用使用的原生入口执行随机的领域命令（导入、阅读进度、批注、
书签、书架、标签、元数据、删除、合并、同步设置、聊天和记忆），再由模拟的中继和
一条不保序的传输按随机日程投递：部分推送、丢失确认、崩溃、重复与乱序、长时间离线、
时钟偏差、重建、检查点引导和从完整备份恢复。判定依据是[同步引擎](../architecture/sync-engine.md)
写明的语义：每一步后投影等于本机日志的重放，且本机的本地层（自己保存的渲染片段、
只属于自己的失败回合占位）经得住替换投影的任何路径；全部事件到齐后各设备一致，任何
顺序和分批得到同样的投影，重复投递不改变任何东西，不丢失也不复活事件。比较范围和按
保留规则排除的设备本地状态写在该文件开头。

它随 `cargo test -p read-aware-store` 运行，默认 24 个场景。跑得更久：

```sh
PROPTEST_CASES=2000 cargo test -p read-aware-store --lib sync_model
PROPTEST_CASES=500 PROPTEST_RNG_SEED=7 SYNC_MODEL_MAX_OPS=150 cargo test -p read-aware-store --lib sync_model
```

`PROPTEST_RNG_SEED` 固定种子，换种子就是换一批场景；`SYNC_MODEL_MAX_OPS`（默认 70）
加长每个场景。每个场景单线程运行，多个种子可以并行：先
`cargo test -p read-aware-store --lib --no-run` 编译一次，再用不同的种子同时运行它打印的
测试程序，参数为 `sync_model`。

失败时输出原因和收缩后的最小场景，用同一个种子可以复现。修复时把最小场景改写成
`storage/tests.rs` 末尾“Found by the model-based sync tests”一节里的固定测试（两台设备
各自操作，再互相交换日志），确认它在修复前失败，在根因处修复；属于设计如此的差异
写进该文件开头的排除说明，而不是放宽判定。

## 形式化模型：每一种顺序

同步的一步常常要「读存储、问中继、再写存储」，中间可能插进读者的操作、另一台设备的请求
或一次退出。书中对话也一样：一轮问答要存两次，中间读者可能删掉一问、再问一句、离开这本书，
另一台设备的消息也可能合并进来。统计页则要在同步、删书、重复书合并之后，把每一天仍说得一分不差。这类错误只在某个特定的先后顺序下出现，随机测试碰得到碰不到要看运气。
`specs` 用 [Quint](https://quint-lang.org) 写下这些规则，由 TLC 检查模型能到达的
**每一个**状态：

| 模型 | 规则对应的代码 | 不变量 |
| --- | --- | --- |
| `relay-blobs` | 中继的整块写入、分片提交、清理和删除（`router.ts`、`mailbox-core.ts`） | 上传被接受的文件在中继上是完整的（描述符指向的分片都在），否则有删除记录让设备再问 |
| `snapshots` | 检查点的发布和清理 | 槽位里总是已发布过的最新检查点，它的文件还在 |
| `account-deletion` | 删除账号与仍在途中的上传、推送 | 删除和在途请求都结束后，中继上没有这个账号的事件和文件 |
| `events` | 推送、拉取分页、确认、中断和重试 | 一个事件只编号一次；移出待发队列的都在中继上；游标之前没有缺失；检查点恰好等于它位置之前的事件 |
| `device-blobs` | 一台设备上的上传、核对、下载、删除记录，与读者更换或移除文件交错（`sync-engine.ts`、`blob_downloads.rs`） | 没有操作在进行、删除记录也读完时，标为已同步的文件确实在本机和中继上，读者最后选的内容已送到 |
| `connection` | 换账号、断开、中途退出（`connection-lease.ts`、`sync-scheduler.ts`） | 邮箱里只有用本账号密钥加密的事件；“已发送”和游标说的是它们所属的账号 |
| `scheduler` | 运行中到达的写入、通知和「立即同步」的合并 | 停下来时，本机的写入都已推送，远端的都已拉取 |
| `transport-run` | WebDAV 上按一次「立即同步」：一轮接一轮、等待后继续、换连接（`sync-run.ts`、`sync-scheduler.ts`） | 不会在还有文件没传时说「已同步」；传成过东西的一次同步，等完全部几次等待才放弃；每个文件只计一次；没人要求的一轮不会跑 |
| `status` | 状态行与同时进行的下载 | 静止时显示的是这个连接最后一轮的结果 |
| `transport-feed` | WebDAV 的批次列表与欠下的批次（`transport-feed.ts`） | 游标走过的批次要么已合并，要么记在欠账里 |
| `transport-keys` | 两台设备同时初始化一个 WebDAV 文件夹 | 都使用文件夹里的那一把密钥 |

以上在 `specs/sync`，下面这个在 `specs/conversation`：

| 模型 | 规则对应的代码 | 不变量 |
| --- | --- | --- |
| `book-conversation` | 一本书的对话：提问、回答、保存被拒、重新生成、停止、删除、离开再回来，与另一台设备的消息和删除交错（`useBookConversation.ts`、`live-turns.ts`、`conversation-store.ts`、`conversation-runtime.ts`） | 没人要删的不会被删；删掉的不会回来；收下的问题都会问出去；正在回答的问题在屏幕上；停下来时，屏幕上的就是存储里的 |

统计页的两个在 `specs/stats`：

| 模型 | 规则对应的代码 | 不变量 |
| --- | --- | --- |
| `reading-time` | 页面上的阅读时间：阅读中的计时、一次阅读的结束、同步送来的时间，与它们各自引起的重读交错（`apps/web/src/state/ui.ts` 的 `reloadReadingStats`） | 页面显示的从不多于读过的；没有书开着、一切停下来时，页面上的就是存储里的全部 |
| `diary` | 一份事件日志经投影（`apply.rs`）变成统计页的日记（`readingRecord`、`diaryOf`）：阅读、读完、划线、删书、恢复、重复书合并，任意顺序 | 读过的时间都说到，不多不少；每条划线、每本读完的书在它那天说一次；书库里没有的书只剩时间；说“没有读”的日子确实没有读；每天的封面在每台设备上是同一本 |

日志模型里没有“送达”这一步：设备总是按时钟顺序重放它手里的事件，而它此刻手里的那些本身就是模型
走得到的一份日志，所以对每份日志成立，就是对同步途中每台设备的每一刻成立。

每个文件末尾是几个实例。`holds…` 是代码现在的规则，不变量必须成立；`without…`、`with…`
拿掉或换掉其中一条规则，不变量**必须被违反**：这证明那条规则确实需要，也证明模型看得见
它要防的错误。

```sh
bun run check:models                                  # 全部，一两分钟
bun run check:models device-blobs                     # 一个模型
bun run check:models device-blobs:withoutCursor --trace   # 一个实例，并打印走到违反的每一步
bun run check:models --deep                           # 加上状态更多的 holdsDeep… 实例
```

需要 Java 21 以上（`JAVA_HOME` 或 `PATH` 上的 `java`）。检查器不在 workspace 的依赖里，第一次
运行时按 `specs/bun.lock` 安装 Quint，Quint 再下载 Apalache（约 190 MB，放在 `~/.quint`）。

模型检查的是设计，不是代码，所以两边要一起改，并由跑真实代码的测试接上：

- `apps/relay/test/interleaving.test.ts`：中继处理两三个同时到达的请求，由 fast-check 决定每次
  存储调用的先后，也决定某个请求在哪一步死掉。
- `apps/web/src/platform/sync/sync-interleaving.test.ts`：同步引擎的一轮、一次下载和读者的操作
  同时进行，每次存储调用和请求排队等顺序。
- `apps/web/src/features/ai/hooks/useBookConversation.interleaving.test.tsx`：真实的对话 hook、
  存储和生命周期，跑在按 `ai_chat_commit` 规则应用事件的存储上，读者、模型、存储和另一台设备
  的每一步由 fast-check 排顺序。它还检查模型略去的先后：每条回答都在自己的问题下面，屏幕上
  出现过的话不会中途消失。
- `apps/web/src/state/reading-stats.interleaving.test.ts`：应用自己的阅读时间状态，跑在每次读取都排队等
  顺序的存储上：几本书在计时、一次阅读结束、同步送来别的设备的时间、有的读取失败，由 fast-check 排顺序。
- `apps/web/src/features/stats/lib/diary.property.test.ts`：统计页自己的函数，跑在几十本书、跨几年、
  时钟相差很远的随机历史上：时间不多不少、每条划线和读完都说到、月和年的翻页走得到每一天。

它们随 `bun run test` 以较小的次数运行；`RELAY_INTERLEAVINGS`（默认 300）、
`SYNC_INTERLEAVINGS`（默认 3000）、`CONVERSATION_INTERLEAVINGS`（默认 200）、
`STATS_INTERLEAVINGS`（默认 500）和 `STATS_HISTORIES`（默认 300）加大次数。
次数大时给 `bun test` 加上够长的 `--timeout`，测试自己不设时限。
`models` workflow 每晚用新的种子把这五组、
下文的两个随机模型测试、上文 Agent 工具的两组和 `--deep` 的模型跑得久得多。

改这些规则时：先改模型，看不变量是否仍成立，再改代码；新增一条规则就加一个拿掉它的
`without…` 实例，并确认在代码里撤掉它时交错测试或一个固定测试会失败。发现的问题照旧留下
一个写明步骤的固定测试。

## 同步引擎与中继：真实中继、故障注入和随机历史

`apps/web/src/platform/sync` 的引擎测试不再对着手写的假中继跑。
它们和上面的界面集成测试用同一个 `apps/web/tests/helpers/sync-relay.ts`：`realRelay()`
在进程内启动 `apps/relay` 本身（`@read-aware/relay/test-harness` 的 `makeRelay`：内存
SQLite 和对象存储），把一台已登录设备的 relay client 交给引擎，请求经同一种
`FaultyNetwork` 线路直接调用中继的请求处理器，所以路由、鉴权、限流、额度、分页、
删除记录和检查点前置条件都是中继的真实实现。`sync-engine.test.ts`、`blob-reclaim.test.ts`、
`sync-faults.test.ts` 和 `sync-model.test.ts` 都跑在它上面。WebDAV 一侧同样只有一个
`tests/helpers/webdav-server.ts`：`webdavFolder()` 把 `plugins/webdav-sync` 的客户端和
传输接到插件自带的假 WebDAV 服务器（与 `installWebdavServer` 是同一个服务器和
`FaultyDav` 线路），再经应用的 `transport-feed.ts` 交给引擎。这两个后端和中继、插件包
只能从测试引用（`lint:deps` 的 `sync-backends-only-in-tests` 规则）。

- `sync-relay-contract.test.ts`：同一组协议场景依次跑真实中继、WebDAV 传输和
  `sync-test-kit.ts` 的内存假中继，假中继因此不会和它代替的中继悄悄分叉。设计上的差异
  按能力写明：只有编号邮箱（中继、假中继）对重复推送返回第一次的 seq、每个事件只拉到
  一次、有 `haveEvents`、文件版本、检查点和额度；WebDAV 的一页可以超过请求的条数，
  重复推送的事件可能被拉到两次（按 id 合并是幂等的）。
- `sync-faults.test.ts`：引擎和后端之间逐个注入有名字的故障，再检查后续几轮收敛、
  不丢、不重、不重复上传：提交后响应丢失、超时、5xx 和 429 连发、会话中途失效（401）、
  事件和文件额度、同一页收到两次、响应被截断、并发请求乱序；以及在推送后确认前、
  合并一页后提交游标前、文件分片上传和下载中途、发布检查点后、补齐旧日志中途杀掉应用，
  用持久化的状态启动新引擎继续。WebDAV 另有残缺写入、丢失应答造成的重复批次、
  423/5xx、列出后读到 404、多台设备同时写，以及服务器空间不足（507）后恢复。
  设备一侧的存储是 `tests/helpers/sync-model-device.ts`，按原生存储的同步契约实现
  （`sync_*` 表的状态迁移、投影过期时不释放文件等），文件开头写明它对照的原生代码。
- `sync-model.test.ts`：用 fast-check 随机生成 2 到 4 台设备的历史：写入（笔记、超过
  单条记录上限的大事件、导入书、移除书、导入和移除字体）、同步和取文件的操作、由测试
  决定先后的请求投递（每个请求可能成功，或丢失、超时、5xx、429、截断、重复、写一半、
  空间不足、被锁）、任意时刻崩溃、登出再登录、加入新设备、改方案、限流和时间流逝。
  每段历史结束后修好网络、补齐操作，同步到没有东西再移动，然后检查：每台设备的日志
  恰好是全部事件各一次，投影等于日志的重放；游标从不倒退也不跳过；确认过的事件和文件
  不再上传；被引用的文件在后端和每台设备上逐字节相同；引擎能停下来（有限轮数内没有
  再要做的事，不会空转）；用户可见的状态最后是正确的（没有残留的额度或错误提示）。
  中继和 WebDAV 各跑一遍。

模型测试默认每个后端 25 个场景，随 `bun test` 运行。跑得更久（在 `apps/web` 下）：

```sh
SYNC_MODEL_CASES=2000 bun test src/platform/sync/sync-model.test.ts
SYNC_MODEL_CASES=3000 SYNC_MODEL_SEED=7 SYNC_MODEL_MAX_COMMANDS=200 bun test src/platform/sync/sync-model.test.ts -t "over webdav"
```

`SYNC_MODEL_SEED` 固定种子，换种子就是换一批场景；`SYNC_MODEL_MAX_COMMANDS`（默认 60）
加长每段历史；`-t "over relay"` 或 `-t "over webdav"` 只跑一个后端。2000 个场景在中继上
约十秒。失败时 fast-check 打印种子和收缩后的最小场景；把场景原样贴进该文件末尾
“histories a random run once broke”一节，确认它在修复前失败，在根因处修复。
属于后端设计如此的差异写进 `tests/helpers/sync-model.ts` 的判定里并说明原因，
不要放宽判定。

## 选哪一层

- 控件的语义、键盘、焦点：组件测试，并让它的 story 覆盖各个状态。
- 视觉状态、主题、对比度、布局：story（Story 测试会检查它）。
- 一条功能流跨过 hook、domain 和 IPC 的行为，包括失败时界面怎么说：集成测试。
- 阅读界面里要有书页布局才看得到的行为（翻页、选区、点按、标注、缩放）：阅读器运行时的 `reader-view` 套件。
- 一个桌面命令自己的规则（路径、授权、凭据、插件文件、备份任务的归属、错误码）：桌面命令测试。
- 原生端的真实行为（SQLite、导入、同步、文件、插件运行时）：端到端测试。
- 迁移、投影规则或存储格式的改动：升级测试（每个发布版写的库都要升上来）。
- 事件格式、同步协议或中继的改动：混合版本测试（发布过的存储和同步客户端要能和它一起工作）。
- 读不可信文件的原生代码（书、图片、导入的数据库）：Rust 单元测试，加上模糊测试找到的回归用例。
