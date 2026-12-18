# 端到端测试与应用驱动

桌面应用的端到端测试和 Agent 驱动基于 Understudy。它是一个通用的 Tauri 自动化框架，ReadAware 是它的
第一个使用方。框架怎样接入应用、API、协议和限制见
[Understudy README](../../packages/understudy/README.md)。本文只说明 ReadAware 的接入方式和验证记录。
Understudy 替代了此前 vendored 的 Tauri MCP bridge。

## 常用命令

| 要做什么 | 命令（仓库根目录） |
| --- | --- |
| 跑全部端到端测试 | `bun run test:e2e`（可加文件名过滤或 `bun test` 参数，如 `bun run test:e2e reader`） |
| 驱动正在运行的 `bun run dev` | `bun run understudy snapshot`、`bun run understudy click ref=e5` 等，完整命令见 `bun run understudy --help` |
| 启动一个隔离实例 | `bun run understudy launch -- --library book.epub`，之后的命令加 `--session <打印出的文件>`，用完 `bun run understudy close --session <文件>` |

在 `apps/desktop` 里也可以直接用 `bun run test:e2e` 和 `bunx understudy …`：`understudy` 会从当前目录
向上查找 `understudy.config.ts`。

## ReadAware 的接入

- `bun run dev` 带 cargo feature `understudy` 构建。这个 feature 接入
  `tauri-plugin-understudy`，release 构建不能开启它。`lib.rs` 里的接入点：
  - 启动前调用 `validate`，隔离启动只接受编译期验收身份；
  - 隔离实例跳过单实例锁和窗口位置的恢复与保存，在 macOS 上不在启动时激活应用；
  - 退出请求走 `exit_coordination`，与用户退出应用的路径相同。
- 端到端构建使用独立身份 `com.readaware.app.e2e`（`src-tauri/tauri.e2e.conf.json`），通过
  `READAWARE_ACCEPTANCE_IDENTITY` 编译进二进制。cargo profile 是 `e2e`，产物在 `target/e2e/`，
  不会覆盖 `bun run dev` 正在运行的二进制。
- `apps/desktop/e2e/readaware.ts` 是 ReadAware 的 harness：
  - 构建插件、阅读引擎和 `read-aware-desktop`、`ra` 两个二进制；
  - 在 `localhost:5186` 提供前端；
  - 用 `ra init`、`ra import` 把书导入隔离 profile；
  - 判断应用是否就绪：`#root` 已挂载，启动闪屏已消失。
  `apps/desktop/understudy.config.ts` 把这些交给 Understudy 的测试运行器和命令行。
- 测试文件是 `apps/desktop/e2e/*.e2e.ts`，通过 `launchReadAware({ library })` 启动实例。
  foliate-js 把书渲染在 closed shadow root 里的 iframe 中，用 `app.locator("iframe").frame()` 进入；
  判断内容在不在当前页用 `toBeInViewport`，`toBeVisible` 不能区分。

## 验证记录

2026-12-18，macOS（M5 Pro）：

- 单次执行耗时中位数 0.3–0.6 ms。
- PNG 截图约 24 ms，JPEG 约 8 ms；旧 MCP bridge 截图约 870 ms。
- 隔离实例从启动到写出会话约 70 ms（首次冷启动约 2.4 s），到应用就绪约 1.4 s。
- 5 个端到端用例分布在 2 个文件里，并行运行 8 s。
- 运行期间持续记录前台进程，测试实例从未成为前台应用。
- 隔离实例的数据、缓存、日志和 WebKit 存储都留在 profile 内，真实的 `~/Library` 下没有出现 e2e 身份的目录。
