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
- 测试文件是 `apps/desktop/e2e/*.e2e.ts`，通过 `launchReadAware({ library })` 启动实例。实例的系统语言
  固定为 `en-US`（Understudy 的 `locale` 选项），选择器用英文界面的名字，不随开发机语言变化。
  foliate-js 把书渲染在 closed shadow root 里的 iframe 中，用 `app.locator("iframe").frame()` 进入；
  判断内容在不在当前页用 `toBeInViewport`，`toBeVisible` 不能区分。

## 测试覆盖

每个文件启动一个自己的实例，文件之间并行，文件内的用例按顺序执行、共享状态。书来自
`packages/agent/fixtures`；`refactoring.epub` 去掉了图片，书页里没有图。

| 文件 | 覆盖内容 |
| --- | --- |
| `shelf.e2e.ts` | 空书库的导入引导、主导航切换、空的阅读统计，未配置 API key 时 Agent 报错并能跳到 AI 设置 |
| `library.e2e.ts` | 书架列出书和作者、星标、列表视图与阅读状态、按书名和作者排序名排序、命令面板按作者找书并打开 |
| `book-details.e2e.ts` | 详情里的文件元数据、编辑书名后书架跟着变、取消编辑、删除前确认 |
| `reader.e2e.ts` | 中文书的封面图从书文件加载、键盘翻页、截图分辨率 |
| `reading.e2e.ts` | 目录跳章和"回到原处"、阅读历史快捷键、翻页、书内搜索、书签、选中文字加高亮、字号设置生效、笔记页列出高亮，重启后阅读位置、高亮、书签都还在 |
| `settings.e2e.ts` | 快捷键打开设置、明暗主题切换、界面语言切换，重启后语言和主题保留 |

`apps/desktop/e2e/ui.ts` 放共用的步骤：书架上找书（网格和列表两种布局）、打开书并等书架淡出、
显示阅读器顶栏（空格键会切换它，所以先检查再按）、开关侧栏、读顶栏的页码。

写新用例时注意：

- 选择器是严格的，同名的按钮（Notes、Medium、Author、Delete 等）要限定在所在的 group、region 或 dialog 里。
- 断言效果，不断言控件状态：排序看书的先后位置，字号看 iframe 里的计算样式，主题看根元素的 `data-theme`。
- 不写 `sleep`。元素用重试断言，页码、计算样式这类值用 `expect(async () => { … }).toPass()`。
- 不碰会离开 webview 的功能：导入、换封面、导出会弹系统面板；开机启动、系统词典会影响系统。
  书一律在启动前用 `ra import` 放进 profile。

## 已知问题

- 书签有时用错章节名，原因未定位。`reading.e2e.ts` 的流程停在 *Refactoring* 第 3 章第一屏时，加的书签
  在 macOS 上大约四次有一次叫 "Mysterious Name"，那是下一页的小节。相关的观察：用目录跳到第 3 章的瞬间，
  章节有时先排成第一屏就出现 "Mysterious Name" 的版式，目录也把它标为当前项；1.5 s 内重排，这一节移到
  下一页，当前项回到第 3 章。用例里以 `test.todo` 记录，书签用例只检查书签归在
  第 3 章下。

## 验证记录

2026-12-18，macOS（M5 Pro）：

- 单次执行耗时中位数 0.3–0.6 ms。
- PNG 截图约 24 ms，JPEG 约 8 ms；旧 MCP bridge 截图约 870 ms。
- 隔离实例从启动到写出会话约 70 ms（首次冷启动约 2.4 s），到应用就绪约 1.4 s。
- 30 个端到端用例（另有 1 个 todo）分布在 6 个文件里，并行运行约 26–36 s，连续 30 次全部通过。
- 此前 10 次运行期间每 0.3 s 记录一次前台进程，共 753 次采样，测试实例从未成为前台应用。
- 隔离实例的数据、缓存、日志和 WebKit 存储都留在 profile 内，真实的 `~/Library` 下没有出现 e2e 身份的目录。
