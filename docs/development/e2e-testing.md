# 端到端测试与应用驱动

桌面应用和手机构建（iOS 模拟器、Android 模拟器）的端到端测试和 Agent 驱动基于 Understudy。它是一个通用的 Tauri 自动化框架，ReadAware 是它的
第一个使用方。框架怎样接入应用、API、协议和限制见
[Understudy README](../../packages/understudy/README.md)。本文只说明 ReadAware 的接入方式和验证记录。
Understudy 替代了此前 vendored 的 Tauri MCP bridge。

## 常用命令

| 要做什么 | 命令（仓库根目录） |
| --- | --- |
| 跑全部桌面端到端测试 | `bun run test:e2e`（可加文件名过滤或 `bun test` 参数，如 `bun run test:e2e reader`） |
| 在 iOS 模拟器上跑手机用例 | `bun run --filter @read-aware/desktop test:e2e:ios` |
| 在 Android 模拟器上跑手机用例 | `bun run --filter @read-aware/desktop test:e2e:android` |
| 驱动正在运行的 `bun run dev` | `bun run understudy snapshot`、`bun run understudy click ref=e5` 等，完整命令见 `bun run understudy --help` |
| 启动一个隔离实例 | `bun run understudy launch -- --library book.epub`，之后的命令加 `--session <打印出的文件>`，用完 `bun run understudy close --session <文件>` |

在 `apps/desktop` 里也可以直接用 `bun run test:e2e`、`bun run test:e2e:ios`、`bun run test:e2e:android`
和 `bunx understudy …`：`understudy` 会从当前目录向上查找 `understudy.config.ts`。两个手机命令各自先构建
对应平台的 debug 包（带 `understudy` feature，前端打进包里，不需要 dev server），不要同时跑：两边的构建
写同一份前端产物。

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
| `organize.e2e.ts` | 多选批量打标签和评分、管理标签里改名、在详情里加减标签、右键菜单把书放进新书单、书单改名、删除书单保留书，重启后标签、评分、书单都还在 |
| `reader.e2e.ts` | 中文书的封面图从书文件加载、键盘翻页、截图分辨率 |
| `reading.e2e.ts` | 目录跳章和"回到原处"、阅读历史快捷键、翻页、书内搜索、书签、选中文字加高亮、字号设置生效、笔记页列出高亮，重启后阅读位置、高亮、书签都还在 |
| `reader-tools.e2e.ts` | 给高亮写笔记、进度滑块跳到末尾和开头、翻过最后一页出现读完页并标记已读、插图查看器缩放、单本书切换滚动模式而其他书仍分页 |
| `formats.e2e.ts` | PDF（翻页、大纲、内部链接）、漫画包、MOBI 和 KF8（AZW3）、FB2 脚注、纯文本和 Markdown，都能上书架并打开 |
| `agent.e2e.ts` | 在设置里连接 OpenAI 兼容服务；Agent 用工具查书架回答并给会话起名、决定打开书、在后来的会话里记得读者说过的话、针对选中段落按书的原文回答、书内会话跟着书走、回答失败报错后重试成功；模型只收到用例写好的请求 |
| `plugins.e2e.ts` | 内置插件全部安装并启用、关掉后贡献消失再打开恢复、编辑主题、词典按上下文查词、逐句朗读走配置的语音服务、订阅 RSS 并把文章当书读 |
| `sync.e2e.ts` | 两台设备通过 WebDAV 同步：第一台设定口令、服务器上只有密文；第二台用同一口令加入并拿到书架和书文件；一台上的高亮到达另一台 |
| `pages.e2e.ts` | 阅读统计计入在书里停留的时间、每周提醒的创建/编辑/关闭/删除、关于页的版本、数据与同步页显示书库位置 |
| `ios/phone.e2e.ts`、`android/phone.e2e.ts` | 手机构建（`phone.ts` 的同一组用例）：全新安装的空书架、手机宽度下的布局和设置、整屏截图；书从原生资源协议加载图片、键盘翻页、重启后阅读位置保留 |

AI、插件和同步的用例不连外网，换成本机的假服务：

- `fake-model.ts`：OpenAI 兼容的模型服务，应用通过 "Custom" 提供方连它，走产品自己的请求路径。用例逐条
  编排回答，没编排的请求记下来并回错误，所以用例不会靠没写过的回答通过。`ai.ts` 负责连接和区分应用发出的
  各类请求。
- `fake-web.ts`：插件访问的网络服务（RSS 源、语音合成），记录应用请求了什么。
- `fake-webdav.ts`：内存里的 WebDAV 服务器，实现同步客户端用到的那部分 RFC 4918，带 Basic 认证。

`apps/desktop/e2e/ui.ts` 放共用的步骤：书架上找书（网格和列表两种布局）、打开书并等书架淡出、
显示阅读器顶栏（空格键会切换它，所以先检查再按）、开关侧栏、读顶栏的页码、跳到 *Refactoring* 第 3 章。

### 手机构建

`apps/desktop/e2e/mobile.ts` 是手机的 harness，`understudy.ios.config.ts`、`understudy.android.config.ts`
把它交给测试运行器：

- 测试只用自己的设备，首次使用时创建：iOS 模拟器 "ReadAware E2E"（iPhone 17 Pro，最新的 iOS 运行时），
  Android 虚拟设备 `ReadAware_E2E`（`android-36` arm64 镜像、pixel_7，控制台端口 5580，开发用的模拟器
  从 5554 开始）。两者都无窗口运行，开发用的模拟器和手机不受影响。
- 手机工程按应用的真实身份 `com.readaware.app` 生成，没有隔离 profile。每个 `describe` 重新开始：iOS 上
  卸载再安装，Android 上清空应用数据。
- 书用宿主机上的 `ra init`、`ra import` 预置：iOS 模拟器的应用容器就是 Mac 上的目录，直接写进
  `Library/Application Support/com.readaware.app`；Android 上先在临时目录建好书库，再用
  `copyIntoApp`（`adb push` 加 `run-as cp`）放进应用数据目录。
- iOS 实例用 `-AppleLanguages (en)` 固定英文界面；新建的 Android 虚拟设备默认就是 en-US。
- Android 构建需要 SDK、NDK 和 JDK 21：取 `ANDROID_HOME`、`NDK_HOME`、`JAVA_HOME`，没设时用 Homebrew 的
  默认位置（`/opt/homebrew/share/android-commandlinetools`、其中最新的 NDK、`/opt/homebrew/opt/openjdk@21`）。
- 手机上连按两次方向键只翻了一页（推测是翻页动画期间的按键被丢弃，没有核实），用例每按一次就等新的一页
  出现。控制栏显示时第一次按键只收起控制栏。阅读位置用"哪段内容在视口里"判断：进度滑块的页码按位置估算，
  和实际翻过的屏数对不上，有的书顶栏只显示章节名。
- 测试运行器开始时如果设备没开，`prepare` 启动它，跑完再关掉；设备原本开着就保持原样。直接用 `bun test`
  跑单个手机文件时，设备留着不关，方便反复运行。

写新用例时注意：

- 选择器是严格的，同名的按钮（Notes、Medium、Author、Delete 等）要限定在所在的 group、region 或 dialog 里。
- 断言效果，不断言控件状态：排序看书的先后位置，字号看 iframe 里的计算样式，主题看根元素的 `data-theme`。
- 不写 `sleep`。元素用重试断言，页码、计算样式这类值用 `expect(async () => { … }).toPass()`。
- `restart()` 返回新实例，要写成 `app = await app.restart()`；继续用旧实例会得到 `understudy/retired` 错误。
- 隔离实例的页面报告自己有焦点（`document.hasFocus()`），阅读时长这类只在用户看着时才计数的功能照常工作。

## 套件发现并已修复的问题

- 选中文字后约 0.1–1 s，选区和菜单自己消失（笔记卡片同理）。分页器在主线程空闲时报告章节排版完成，发出一次
  位置不变的 relocate（`reason: "anchor"`），阅读器对每次 relocate 都清掉选区、批注菜单和笔记卡片。现在只有
  移动、跳转或改变了位置的重排才收起它们（`lib/relocate-passage.ts`）。
- 书架的乐观进度更新按百分比重新推导阅读状态，读者标记"已读"后再往回翻，按阅读状态分组的书架会把书放回
  "Currently Reading"，直到重新载入；数据库投影本来就保留"已读"（`apply_position`）。现在两边规则一致
  （`library-progress.ts`）。这是排查读完页用例时读代码发现的，用例的偶发失败另有原因：书架列表行只在
  没有进度时显示状态文字，用例改为检查"Finished"分组。

- iOS 上打开书后翻页，阅读器偶尔整个卡死（模拟器上约每 14 轮一次，宿主机负载高时更容易出现）。iOS 的 WebKit
  在一批字体结束后又有字体开始加载时，`document.fonts.ready` 仍交出上一批已经 settle 的 promise（macOS 的
  WebKit 会给新的），还可能在没有任何字体加载时报告 "loading"。分页器排版后等 `ready` 再重排，于是在
  microtask 里无限重排，页面再也不让出主线程。现在排版后逐个等仍在加载的字体自己的 `loaded`，每个字体只等
  一次，且只有确实有字体加载成功才重排（`foliate-js/src/paginator-view.ts`，运行时回归用例在
  `foliate-paginator-regressions.ts`）。定位时用的办法：在页面里包装 `structuredClone` 等函数，长 task 中
  把调用栈写进 localStorage，再从 Mac 上读模拟器数据容器里的 SQLite 文件；卡死时 evaluate 和 Web Inspector
  都拿不到结果。

## 没有覆盖的部分

- 会弹系统面板的功能：从文件选择器导入书、导入文件夹、换封面、导出书、完整备份的导出和恢复、诊断信息导出、
  上下文包导出。合成事件打不开也操作不了原生面板；要覆盖它们，需要在原生侧给 `save_targets::choose`、
  `folder_dialog` 和文件选择器加上隔离实例才读取的预设答案，这次没有做。书一律在启动前用 `ra import` 放进
  profile。
- 会影响系统的功能：开机启动、系统词典、通知的实际弹出。
- 手机上的触摸手势（滑动翻页、长按菜单）：Understudy 只合成 DOM 事件，不合成触摸。手机用例只覆盖手机构建
  特有的部分，功能本身由桌面用例覆盖。
- 真机、Windows 和 Linux 上的运行；CI 还没有接入。

## 已知问题

套件发现、但还没修的应用问题。能写成断言的以 `test.todo` 记在对应文件里，用例本身绕开它们只检查其余行为。

- 书签有时用错章节名，原因未定位（`reading.e2e.ts`）。流程停在 *Refactoring* 第 3 章第一屏时，加的书签
  在 macOS 上大约四次有一次叫 "Mysterious Name"，那是下一页的小节。相关的观察：用目录跳到第 3 章的瞬间，
  章节有时先排成第一屏就出现 "Mysterious Name" 的版式，目录也把它标为当前项；1.5 s 内重排，这一节移到
  下一页，当前项回到第 3 章。书签用例只检查书签归在第 3 章下。
- 用目录跳到 *Refactoring* 第 3 章后立刻选字，上一条的重排把段落挪到别处时，选区和笔记编辑框会随之收起。
  这符合"位置变了就放开段落"的规则；`reader-tools.e2e.ts` 的笔记用例在翻页到达的第 2 页上选字，避开这次重排。
- "New conversation" 要等选择存好才切换会话，在这之前输入并立即发送的消息会落进上一个会话
  （`agent.e2e.ts` 的 todo）。
- 书内对话每次挂载都会重新采用最后一次 "Ask AI about this" 的段落，重新打开书后，已经问过的段落又作为待发
  附件回来（`agent.e2e.ts` 的 todo）。
- 共享的 `Dialog`（`packages/ui/src/Dialog.tsx`）对到达 window 的每个 Escape 都关闭自己，里面的菜单和对话框
  只 `preventDefault`，拦不住。在设置里关一个下拉菜单或"新建提醒"对话框，会把设置一起关掉
  （`pages.e2e.ts` 的两个 todo）。
- 刚切换到滚动模式后立即按 Escape，外观弹层有时不关，稍后再按才生效，原因未定位。用例重试 Escape。
- WebDAV 的密码字段在失去焦点时才保存。密码填完立刻点 Connect，探测请求不带密码。用例先 Tab 离开字段，
  等出现 "Clear" 按钮再连接。
- iOS 模拟器上，书页 iframe 里阅读字体 Inter 的部分 face 处于 "error"，其余停在 "unloaded"，原因没有调查；
  可能意味着那里显示的是回退字体。
- 同步进行中提交的改动要等下一次同步：离开书时阅读会话约 0.3–0.5 s 后才记下，刚好赶上一次同步就会留下
  一条待发送。用例重复按 "Sync now"，直到没有待发送的改动，和读者的做法一样。

## 验证记录

2026-12-18，macOS（M5 Pro）。

框架本身（在最初 6 个文件、30 个用例的版本上测得）：

- 单次执行耗时中位数 0.3–0.6 ms。
- PNG 截图约 24 ms，JPEG 约 8 ms；旧 MCP bridge 截图约 870 ms。
- 隔离实例从启动到写出会话约 70 ms（首次冷启动约 2.4 s），到应用就绪约 1.4 s。
- 10 次运行期间每 0.3 s 记录一次前台进程，共 753 次采样，测试实例从未成为前台应用。
- 隔离实例的数据、缓存、日志和 WebKit 存储都留在 profile 内，真实的 `~/Library` 下没有出现 e2e 身份的目录。

桌面套件（13 个文件，75 个用例，其中 5 个 todo）：

- 4 个文件并行，用例约 36–44 s；构建已是最新时准备阶段 7–11 s。
- 最近连续 7 次完整运行全部通过（70 pass、5 todo、0 fail），其中最后 2 次在字体重排的最终修复之后。
- 修复前，笔记和"Ask AI"用例的选区大约每 12 次运行丢一次，读完页用例也偶发失败。修复后，最容易失败的 4 个
  文件（`reader-tools`、`agent`、`plugins`、`formats`）连跑 40 次，选区没有再丢；唯一一次失败是读完页用例
  本身的问题，已改正。

手机（各 6 个用例）：

- 修复字体重排循环之前，iOS 套件 10 次运行有 2 次卡死。按套件的顺序循环启动、翻页、重启，同时给宿主机加
  CPU 负载，大约每 14 轮卡死一次。第一版修复（按 `ready` promise 判断一批字体）在同样条件下 50 轮 0 次，
  但 iOS 上晚到的字体不再触发重排；最终版本（逐个等字体）同样条件下 25 轮 0 次。
- 最终版本下 iOS 套件 2 次、Android 套件 1 次全部通过；此前 iOS 另有 3 次、Android 另有 6 次通过。
- 用例约 12–23 s；准备阶段（增量构建、启动设备、安装）iOS 42–93 s、Android 56–91 s。应用从启动到就绪
  iOS 约 2.2 s、Android 约 3 s。
- 设备由运行自己启动时，结束后模拟器回到 Shutdown；事先手动开机的模拟器跑完仍是 Booted。Android 最初几次
  运行结束时 adb 仍列着正在退出的 emulator-5580，因为 `emu kill` 不等模拟器退出；`stop` 改为等到 adb 不再
  列出它之后，每次运行结束时设备和进程都已不在。
