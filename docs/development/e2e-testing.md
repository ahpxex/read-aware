# 端到端测试与应用驱动

桌面应用和手机构建（iOS 模拟器、Android 模拟器）的端到端测试和 Agent 驱动基于 Understudy。它是一个通用的 Tauri 自动化框架，ReadAware 是它的
第一个使用方，有自己的仓库 [ahpxex/understudy](https://github.com/ahpxex/understudy)：Rust 插件
`tauri-plugin-understudy`（crates.io）和驱动 `@ahpx/understudy`（npm），ReadAware 依赖它们发布的版本。
框架怎样接入应用、API、协议和限制见它的 README；框架本身的改动在那个仓库里做、发版，再在这里升级版本。
本文只说明 ReadAware 的接入方式和验证记录。
Understudy 替代了此前 vendored 的 Tauri MCP bridge。

## 常用命令

| 要做什么 | 命令（仓库根目录） |
| --- | --- |
| 跑全部桌面端到端测试 | `bun run test:e2e`（可加文件名过滤或 `bun test` 参数，如 `bun run test:e2e reader`） |
| 停在失败的那一步，接着试 | `bun run test:e2e reader --hold`，见[用例失败时](#用例失败时) |
| 量桌面用例走到了应用的哪些部分 | `bun run test:e2e:coverage`（可加文件名过滤） |
| 给每个页面拍一张，和之前的版本对比 | `bun run shots`，见[界面拍照对比](#界面拍照对比) |
| 在 iOS 模拟器上跑手机用例 | `bun run --filter @read-aware/desktop test:e2e:ios` |
| 在 Android 模拟器上跑手机用例 | `bun run --filter @read-aware/desktop test:e2e:android` |
| 桌面、iPhone、Android 三端同一账号同步 | `bun run --filter @read-aware/desktop test:e2e:devices` |
| 性能用例：耗时、停顿、内存 | `bun run test:e2e:perf`，见 [性能测试](performance.md) |
| 驱动正在运行的 `bun run dev` | `bun run understudy snapshot`、`bun run understudy click ref=e5` 等，完整命令见 `bun run understudy --help` |
| 多开实例、断网、长期保留数据 | `bun run sandbox up laptop phone`，见 [沙箱](sandbox.md) |
| 启动一个隔离实例 | `bun run understudy launch -- --library book.epub`，之后的命令加 `--session <打印出的文件>`，用完 `bun run understudy close --session <文件>` |

在 `apps/desktop` 里也可以直接用 `bun run test:e2e`、`bun run test:e2e:ios`、`bun run test:e2e:android`
和 `bunx understudy …`：`understudy` 会从当前目录向上查找 `understudy.config.ts`。两个手机命令各自先构建
对应平台的 debug 包（带 `understudy` feature，前端打进包里，不需要 dev server），不要同时跑：两边的构建
写同一份前端产物。

CI（`.github/workflows/ci.yml` 的 `e2e` job）在 macOS、Linux 和 Windows runner 上对每个 PR 和 `main` 跑全部桌面套件，
命令与本机相同。每个 runner 同时跑两个文件（`--parallel=2`）。Linux 上没有桌面会话，套件跑在一条临时会话总线里
（`dbus-run-session -- bun run test:e2e`），每个测试进程自己启动一块虚拟屏幕（`e2e/virtual-display.ts`，需要 Xvfb），
随进程结束。并行的进程不能共用屏幕：同一个 X 显示上的程序共享 PRIMARY 选区，一个实例选中文字，其他实例的选区就会被取消。
在没有桌面的 Linux 机器上也这样跑；有桌面时实例直接开在桌面上，跑测试时不要在别处选文字。CI 设置 `READAWARE_E2E_KEEP_PROFILES=1`，让每个实例的 profile 在关闭后留下；运行失败时，
失败现场（`target/e2e-scenes`）和各实例的 `app.log` 作为 artifact `e2e-failures-<runner>` 上传。本机排查时也可以设这个变量，profile 留在系统临时目录的
`understudy-*` 下。

## 用例失败时

失败的那一刻，Understudy 把每个开着的应用拍下来，连同页面结构和最近的日志存到 `target/e2e-scenes/<套件>/`。
运行结束时打印 `index.html` 的路径，所有失败都在里面；全部通过就什么都不留。报错里有测试文件的行号。
用例的 `test` 从 `@ahpx/understudy` 导入（和 `bun:test` 的用法一样），现场才有用例的名字，数值断言失败时也才会拍。

`--hold` 让失败的用例停在那一步，应用、假模型和 relay 都还开着，最多等 30 分钟（`--hold=5` 是 5 分钟）：

```sh
bun run test:e2e reader --hold               # 停下时会打印是哪一步、为什么
bun run understudy --held snapshot           # 看现在的页面；screenshot、click 等命令都可以用
bun run understudy --held run /tmp/step.ts   # 用代码试：export default async (app, { expect }) => { … }
bun run understudy release --retry           # 重跑失败的那一步，过了就接着跑
bun run understudy release                   # 不试了，让用例失败
```

手机用例同样可以，`understudy` 后面加 `--config understudy.ios.config.ts` 或 `--config understudy.android.config.ts`。

## ReadAware 的接入

- `bun run dev` 带 cargo feature `understudy` 构建。这个 feature 接入
  `tauri-plugin-understudy`，release 构建不能开启它。`lib.rs` 里的接入点：
  - 启动前调用 `validate`，隔离启动只接受编译期验收身份；
  - 隔离实例跳过单实例锁和窗口位置的恢复与保存，在 macOS 上不在启动时激活应用；
  - 退出请求走 `exit_coordination`，与用户退出应用的路径相同。
- 端到端构建使用独立身份 `com.readaware.app.e2e`（`src-tauri/tauri.e2e.conf.json`），通过
  `READAWARE_ACCEPTANCE_IDENTITY` 编译进二进制。cargo profile 是 `e2e`，产物在 `target/e2e/`，
  不会覆盖 `bun run dev` 正在运行的二进制。产品名是 `ReadAware E2E`，应用据此知道自己不是正式版
  （`platform/app-identity.ts` 的 `isInternalBundle`）：默认连本机 relay，不检查更新。
- 测试要直接调用应用自己的函数时（一次写入上千条改动、像后台任务那样写设置），走
  `apps/web/src/platform/test-seams.ts`；页面只在隔离实例里提供它，测试这边的入口是 `e2e/seams.ts`。
- `apps/desktop/e2e/readaware.ts` 是 ReadAware 的 harness：
  - 构建插件、阅读引擎和 `read-aware-desktop`、`ra` 两个二进制；
  - 前端用 `vite build` 打包到 `target/e2e-frontend/dist`，和内置插件一起用 `tauri/custom-protocol` 打进二进制，
    和正式版一样：测试跑的是打包后的代码，受发布版的 CSP 约束，只装随应用附带的插件。不用 dev server，因为它让
    每个实例逐个加载上千个模块（Windows 上每次启动多 8 秒，慢的 runner 上插件会超过 10 秒的激活时限），还占着
    编译进二进制的固定端口。改了前端要重新打包并重新链接应用，一次约一分钟；
  - 用 `ra init`、`ra import` 把书导入隔离 profile；
  - 判断应用是否就绪：`#root` 已挂载，启动闪屏已消失。
  `apps/desktop/understudy.config.ts` 把这些交给 Understudy 的测试运行器和命令行。
- 测试文件是 `apps/desktop/e2e/*.e2e.ts`，通过 `launchReadAware({ library })` 启动实例。实例的系统语言
  固定为 `en-US`（Understudy 的 `locale` 选项），选择器用英文界面的名字，不随开发机语言变化。
  测试可以用 `launchReadAware({ locale })` 换一种系统语言。Linux 上系统要先有这个 locale（`locale-gen`，
  CI 已生成测试用到的几种）；Windows 上 wry 总是用系统的显示语言，换不了，这类测试在那里跳过。
  foliate-js 把书渲染在 closed shadow root 里的 iframe 中，用 `app.locator("iframe").frame()` 进入；
  判断内容在不在当前页用 `toBeInViewport`，`toBeVisible` 不能区分。

## 插件作者的测试运行时

插件市场（ahpxex/readaware-plugins）要求每个上架和更新的插件带端到端测试，在真实应用里跑。作者没有
ReadAware 的源码和构建环境，所以每个 release 附带一个**测试运行时**：
`ReadAware-test-runtime-<版本>-macos-arm64.tar.gz`，由 `release.yml` 的 `test-runtime` job 用
`bun run --cwd apps/desktop build:test-runtime`（`scripts/build-test-runtime.ts`）构建并上传。

- 包里是带 `understudy` feature 的 `read-aware-desktop`、`ra` 和 `runtime.json`（格式版本、应用版本、平台、
  身份、两个二进制的相对路径、relay 地址）。
- cargo profile `test-runtime` 继承 `release`、打开 `debug-assertions`：Understudy 只在 debug 断言下编译；
  前端的打包和嵌入同端到端构建，从 `tauri://localhost` 加载。身份也相同
  （`com.readaware.app.e2e`），relay 指向本机 `127.0.0.1:8796`。
- 内置插件只用打进二进制的那一套，端到端构建也是。直接读源码仓库 `plugins/*/dist` 的只有 `bun run dev`
  （Tauri 的 `dev` 构建，前端来自 dev server），所以即使在构建它的机器上，它装的内置插件也与正式版一致。
- 市场仓库的 harness（`testing/`）按 `types/host-capabilities.json` 的 `appVersion` 下载对应 release 的运行时，
  缓存在 `~/Library/Caches/readaware-test-runtime`；`READAWARE_TEST_RUNTIME` 指向本地构建的运行时目录
  （`target/test-runtime/ReadAware-test-runtime-<版本>-macos-arm64`）即可在发版前验证。
- 目前只有 macOS arm64。

## 测试覆盖

每个文件启动一个自己的实例，文件之间并行，文件内的用例按顺序执行、共享状态。书来自
`packages/agent/fixtures`；`refactoring.epub` 去掉了图片，书页里没有图。用例需要的图片由 `images.ts`
当场生成，不在仓库里放二进制文件。

关掉一个实例时，`launchReadAware` 会看它的 `app.log`：有用例没说过的 `ERROR`，这次运行就算失败
（`unexpected-errors.ts`；Linux 和 Windows 上暂时只打印）。用例没去看的失败因此也会被发现，比如一闪而过的
报错提示、后台任务失败。用例故意制造的失败写在启动参数 `errors` 里。这一条只管走到了的操作：没有用例
按过的按钮，还是要有用例去按。

内置插件（`src-tauri/src/plugin_bundled.rs` 嵌入的那些）各自带一个端到端测试文件
`plugin-<id>.e2e.ts`，在运行的应用里走一遍它的主要流程。`bun run lint` 里的 `scripts/check-plugin-e2e.ts`
检查这一点：新加的内置插件没有自己的文件、或文件里没有 `test(…)`，lint 就失败。

| 文件 | 覆盖内容 |
| --- | --- |
| `sandbox.e2e.ts` | `bun run sandbox`：设备互不相通、断网后补上、崩溃和整体关闭后数据与登录都在 |
| `shelf.e2e.ts` | 空书库的导入引导、主导航切换、空的统计页，没有设置 AI 时 Agent 页先说明并能跳到 AI 设置，照样发送则报错 |
| `library.e2e.ts` | 书架列出书和作者、星标、列表视图与阅读状态、按书名和作者排序名排序、命令面板按作者找书并打开；命令面板用方向键移动选中项、没有匹配时说明 |
| `shelf-actions.e2e.ts` | 书架上每个按钮和右键菜单做的事，网格和列表两种布局：星标、导出、详情、确认后移除、多选后一起移除；批量改系列、出版社和评分再清空，摘标签；改作者和简介再退回文件里的；拖书到另一本上建书单，从列表、磁贴、拖放栏放进书单，在书单里拿出、另建、移除；每处取消和 Escape 都不改变什么 |
| `book-details.e2e.ts` | 详情里的文件元数据、编辑书名后书架跟着变、书名留空时在那一栏说明、取消编辑、删除前确认并说清一起删掉什么 |
| `organize.e2e.ts` | 多选批量打标签和评分、管理标签里改名、在详情里加减标签、右键菜单把书放进新书单、书单改名、删除书单保留书，重启后标签、评分、书单都还在 |
| `reader.e2e.ts` | 中文书的封面图从书文件加载、键盘翻页、截图分辨率 |
| `reading.e2e.ts` | 目录跳章和"回到原处"、"回到原处"的浮条自己消失并随控制栏再次出现、阅读历史快捷键、翻页、书内搜索、书签按所在页开头的章节命名、选中文字加高亮、字号设置生效、笔记页列出高亮，重启后阅读位置、高亮、书签都还在 |
| `marks.e2e.ts` | 给书里的一段划线和改线，去掉的标注能撤销、原样回来，从能做这件事的三处分别按到每个控件：笔记卡片顶上那一排（高亮、下划线、四种颜色、去掉）、选中文字的菜单、点标注出来的菜单；都在标注刚做好的那一刻就改，也不等应用回应就连着按；同一段按两次只留一个标注；有标注的一段写笔记、接连改两次；重启后照样能改能去掉，笔记还在 |
| `reader-appearance.e2e.ts` | 阅读器的外观面板：每项设置改了之后正文真的变了，重启后还在；选了字体后逐个换页面颜色（含插件主题），正文仍用选的字体和字号画出来（按字宽量，不看 `font-family` 的名字），重启后再量一遍 |
| `reader-tools.e2e.ts` | 给高亮写笔记、双击页面选词不弹出顶栏、进度滑块跳到末尾和开头且顶栏不收起、插图查看器缩放、双页模式下顶栏不遮正文、单本书切换滚动模式而其他书仍分页、切换后立即按 Escape 关闭外观弹层且不报错、滚动模式下在短章节下方的空白处滚动进入下一章、滚动模式默认不显示页眉页脚、正文停下后也铺满窗口，外观里的开关只在滚动模式出现，打开后正文在页眉页脚处柔和淡出（截图按像素检查）且翻一屏后没有一行始终是淡的 |
| `book-end.e2e.ts` | 书的最后一页再往后翻一页是牌记（读完页）：方向键、翻页键、滚轮、页边按钮都能翻进去、再翻不动、翻回来还是原来那一页；快慢不一地来回翻十几次、连按不等，最后停在该停的地方；滚动模式要多推一下才进去，往回滚就回到正文；PDF（最后一页先滚到底）和漫画同样；竖排中文书往左翻进去，牌记也是竖排、用书自己的语言；牌记上去标注、聊这本书、回书架各自打开，面板关掉后牌记还在；从目录跳走就离开；读到这里算读完，点"还没读完"后关书、重启都不变，再点"读完了"才进书架的 Finished 分组 |
| `reader-panels.e2e.ts` | 书旁的面板：目录、聊天和顶栏钉住后跟着读者翻页、换书仍在，拖出来的宽度留住；目录里折叠和展开小节；复制选中的字和标注的字；书签改名、打开、搜索、删除、撤销删除；在笔记面板里删标注；插图查看器用按键缩放、旋转、用按钮关闭 |
| `notes-page.e2e.ts` | 笔记页：只看标注、只看笔记、搜索；收窄到一本书并从标注跳到原文；导入 Kindle 的 My Clippings，每条落到原文、再导一次不重复，没有可导入的内容时说明；从列表里删标注，撤销后回来，再删书里也没了；一本书的标注删完后这一页仍停在它上面，换开才从列表里消失 |
| `formats.e2e.ts` | PDF（翻页、大纲、内部链接）、漫画包、MOBI 和 KF8（AZW3）、FB2 脚注（点脚注链接不弹出顶栏）、纯文本和 Markdown，都能上书架并打开；深色页面颜色加滚动模式下 PDF 页面按调色板重绘，纸是深色背景、墨迹仍可见；PDF 页面放大、锁住后翻页仍是原倍率、复位，按页宽或整页适应，深色页面颜色下可以保留原书的颜色 |
| `agent.e2e.ts` | 在设置里连接 OpenAI 兼容服务；Agent 用工具查书架回答并给会话起名、决定打开书（模型过两秒才答，读者已回到书架，回答仍进会话）、在后来的会话里记得读者说过的话、针对选中段落按书的原文回答、书内会话跟着书走（打开聊天时光标进输入框，阅读器顶栏重新出现时不抢光标）、重新打开书时问过的段落不再回来、回答里提到的书显示为卡片并跟着书架走（阅读进度更新，书移出书架后卡片注明且不再能打开）、点 "New conversation" 后立即发送的消息进新会话、回答失败报错后重试成功、重新生成最后的回答以及编辑最后一个问题后按新问题重新回答（模型收不到被替换的问答，离开页面再回来仍是编辑后的问题）；模型只收到用例写好的请求 |
| `agent-tools.e2e.ts` | Agent 的每个工具都在运行中的应用里调一遍（模型由用例扮演，见 `tool-hand.ts`），做了什么再用别的工具读回来或在屏幕上看：整理书架、标签和书单，导出、导入、读取 GBK 文本文件和剪贴板，合并同一文件的两个条目，写改删笔记，读者资料、记忆和书的读法，设置、插件、同步、更新和阅读时间，会话，联网搜索，书的目录、正文、链接和图片，书签，逐句阅读、朗读和剧透保护；确认卡片写的是内容而不是内部编号；最后核对应用提供的工具没有漏掉的 |
| `chat.e2e.ts` | 对话里问答以外的东西：建议的问题先进输入框再改；助手反问时选一项、另写或跳过，几个问题用表单答；要删东西时先问读者；思考过程折叠着、点开才看；图片选择、粘贴、放大、撤掉；复制消息、放弃编辑；回答里的链接先给读者看再打开；对话列表搜索、键盘打开、删除、撤销删除；说要全部数据就存成一个文件；引用的段落和字句可以撤掉；插件（`asking-plugin/`）提议的草稿、消息和重答由读者接受或撤掉，接受之前什么都不发出 |
| `book-talk.e2e.ts` | 一本书的同一段对话在聊天面板、段落的笔记卡片和笔记面板里同时进行，模型的回答由用例扣住、按需放行：卡片里提问，回答同时出现在聊天里，从卡片停下后留住已说的；一处在答时另一处等着并留着写好的字；没发出的字存成笔记、发出的不存；失败在卡片里重试；关掉卡片、回到书架再打开书，回答接着写完；回答时换一本书各归各的；聊天里重新生成和编辑，打开着的那一处跟着变；回复某句话；标注的加、改色、取消三处一致，也能从书的笔记列表里删；别处在答时删掉一处的问题，立即消失、撤销后回到原处，都不影响那条回答；书库被别的程序占住时显示尚未保存、再存一次后重开仍在；答到一半退出，重启后问题还在并能重试；没连 AI 时指向设置并把字留作笔记。两台设备经 WebDAV：说的和标的到达另一台开着的卡片；同步前各问一句，合并后各自的回答仍在自己的问题下；回答途中另一台发来新问答和删除，都不被撤销；另一台删掉正在重新回答的问题，不留下没有问题的回答 |
| `plugins.e2e.ts` | 所有内置插件共有的：全部安装并启用，此外没有别的插件、关掉后贡献消失再打开恢复 |
| `plugin-views.e2e.ts` | 插件能显示的每种界面，由用例自带的插件（`specimen-plugin/`）各放一个：表格排序、树、编辑器、分页和搜索的列表、时间线、表单的每种字段和校验、进度；插件的按钮放进顶栏后打开整页或弹层；在假的插件市场里查找、安装、更新、举报、卸载插件，市场连不上时重试；安装时把插件能读的书收窄到一本，之后在它的页面里改 |
| `plugin-calibre-import.e2e.ts` | 用例按 Calibre 9.19 的表结构建一个书库，从选定的文件夹导入：书名、作者、标签、出版社和封面用 Calibre 里的；再导入一次时跳过已导入的书 |
| `plugin-dictionary.e2e.ts` | 词典按上下文查词 |
| `plugin-editorial-themes.e2e.ts` | 编辑主题换上又换回 |
| `plugin-image-background.e2e.ts` | 选一张图片做成阅读主题，选为页面颜色后阅读器在书页后面画出这张图；删掉主题后页面颜色显示为不可用，书页后面不再有图 |
| `plugin-open-library.e2e.ts` | 在本机的假书目里按书名和作者查书：首次出版年、页数、评分、主题等标为来自 Open Library，书自己没有封面时书架立即换上书目的封面 |
| `plugin-reminders.e2e.ts` | 每周提醒的创建/关闭/编辑/删除、本机只在运行时响铃、提醒编辑页按 Escape 先关时间列表再关设置 |
| `plugin-rss-reader.e2e.ts` | 订阅 RSS 并把文章当书读、从书架删掉订阅的书即退订且能重新订阅 |
| `plugin-sentence-reader.e2e.ts` | 逐句、逐段移动，选中文字的快捷键作用于当前句或段（加高亮后笔记里列出）；点当前这一句打开它的菜单，复制、高亮、加下划线、写笔记、带进聊天，Escape 先关菜单再退出；这一句已有标注时只出标注的菜单；工具栏打开各个面板；读数在本次时长和当前时间之间切换 |
| `plugin-tts.e2e.ts` | 逐句朗读走配置的语音服务，不落到系统语音 |
| `book-text.e2e.ts` | 书的正文经 `ra` 读出：没打开过的书，`ra` 说明还没有正文、要在应用里打开；打开后应用边运行，`ra` 边列出章节、搜到原句、从搜到的位置读下去，加 `--so-far` 时不给没读到的章节 |
| `sync.e2e.ts` | 两台设备先从文件夹安装 WebDAV Sync 插件（它在插件市场，不随应用附带），再通过 WebDAV 同步（只在按 Sync now 时同步）：填完密码直接点 Connect、第一台设定口令（恢复包先放到以后）、服务器上只有密文，书文件先写到暂存处再 MOVE 到位；第二台用同一口令加入并拿到书架和书文件；一台上的高亮到达另一台，另一台加的标签回到第一台；一台删掉笔记后另一台才改它，笔记在两台上仍是删除的；服务器拖住请求时顶栏显示同步标记、点开的详情在同步结束后仍在并能进入插件的同步页，同步结束后标记消失；服务器宕机时同步报错并提示再按 Sync now，恢复后补上；服务器改了密码，每台设备在插件设置里换上新密码后恢复；两台在同步前都改了书名，不论哪台先同步，两台最后都是后改的名字；账号页说明在经 WebDAV 同步并通到插件页，在那里断开；插件关掉后在账号页断开 |
| `sync-queue.e2e.ts` | 一架书经 WebDAV 同步，数量是一轮（8 个文件）的几倍：连接后自己把每本书都传完，不再按任何按钮；之后又导入一批，服务器传到一半开始回 503，同步页写明几点自动继续、还剩几本，页眉不显示同步标记，再按一次 Sync now 就传完剩下的，已经传过的不重传 |
| `sync-account.e2e.ts` | 两台设备通过 ReadAware 账号同步（本地运行的官方中继，自动同步）：先看同步能带来什么，再用邮件登录链接（没写邮箱时在那一栏说明，回车就发送）、确认账号、设定口令（太短会提示，设口令的设备随后被提示保存恢复包），第一次同步自动开始，中继存下两本书且没有明文；免费账号的账号页显示免费方案、书文件已用空间和下一档方案（Sync，每月 $5）的升级按钮，数据与同步页不再有账号与方案；第二台登录同一账号，口令错误被拒，书架和书文件自动下来；一台上的高亮不按任何按钮就出现在另一台；书在任一台都从最后停下的位置打开，往回翻也一样；一台删掉的书从另一台消失；中继停住不答时顶栏显示同步标记、点开的详情在同步结束后仍在并能进入数据与同步，同步结束后标记消失；在账号页登出的设备保留自己的书和高亮；恢复包：设口令的设备经保存面板（Understudy 替身作答）存下纯文本恢复包，另一台用包里的恢复密钥代替口令连上（错一位会被指出，大小写、空格和连字符不影响），拿到书架并打开书；三台设备同一账号：第三台加入拿到书架，一台带着没发出的改动退出、回来面对上千条积压仍能发出，开着的书重新排版不抢回另一台读到的位置，开着的书不按 Sync now 就提示另一台读到的章节、只在读者点前往时才跳过去，中继停掉期间两台各自的改动在它恢复后不按按钮就汇合，一条超过单条消息上限的长笔记不挡住后面写的内容；账号页的设备列表：两台设备互相列出（本机标为“This device”，本机一行不另设登出），后加入的一台首次同步后提示书库已在 2 台设备上，一台把另一台登出后，被登出的一台不按任何按钮就进入已登出状态（数据与同步说明需要重新登录并指向账号页，账号页提供重新登录）、书仍在，留下的一台照常同步；账号页显示、复制恢复密钥，重新保存恢复包；退出登录可以反悔；删除账号后中继里没有这个账号，另一台要求重新登录，两台的书都还在 |
| `settings.e2e.ts` | 快捷键打开、Escape 关闭，切换亮暗主题和界面语言，重启后保留；AI 设置里每个提供方各自记住读者选的模型和地址，切换提供方、重新打开面板、重启后都不被默认值覆盖 |
| `settings-controls.e2e.ts` | 设置里其余的控件：通用和 AI 的每个开关重启后仍是读者设的；墨水屏模式和减少动态效果；聊天和笔记的字体；自定义模型的上限和单独的快速模型、OpenRouter 的路由、搜索服务的密钥；给插件命令设快捷键并还原；点页面两侧翻页；显示数据和日志文件夹；检查书库；停用的插件留下的快捷键单独列出并可清掉；顶栏和页眉页脚恢复默认；报告先看后发，发不出时说明；插件单独选用的模型；删除全部数据 |
| `files.e2e.ts` | 经系统面板进出的文件（面板由用例代答，见下文"系统面板"）：从打开面板选书导入，取消则什么都不导入；导入文件夹，子文件夹里的书也进来；选一张图片做封面，再换回自动封面；把一本书的原文件导出到保存面板给的位置（字节与原文件相同），取消则不写文件；选中几本书一起导出到选定的文件夹；诊断包预览后保存；完整备份先指出太短的口令，再用口令加密后保存（age 的 scrypt 格式）；导入字体文件后它出现在已导入字体里；从选定的文件夹或 zip 安装插件，不是插件的 zip 被拒绝并说明；一个书库导出的完整备份恢复进另一个书库，确认汇总时应用的后台记账等恢复结束再写、不打断恢复也不提示保存失败，重载后两边的书都在。每条都核对应用向面板请求了什么（标题、单选多选、文件夹、文件类型、建议的文件名）；导入的字体可以移除，字体列表可以搜索；一本书的记忆也能存成上下文包，没有变化时不另存一版 |
| `pages.e2e.ts` | 统计页计入在书里停留的时间（当年的书和当天的日记）、关于页的版本、数据与同步页显示书库位置；设置里的下拉菜单按 Escape 只关菜单 |
| `stats.e2e.ts` | 统计页：一个月逐日说读了哪些书、划了什么，已移除的书的时间另说；打开图表后每天是那天的封面，指到哪天说哪天，点了到日记的那一天；一年的十二张月历和这一年的书，一直翻得到最早的划线；日记里的书点了打开这本书，离开后回到原来的位置。两台设备经本机中继同步，各有几十本书、几百次阅读，一部分书两台都有：同步后两台说的一样，时间是两边之和，没有一本书出现两次；一台断网时删掉一本书，另一台同时在读它、划它，恢复后一直开着的统计页自己改过来 |
| `devices/sync.e2e.ts` | 桌面、iOS 模拟器和 Android 模拟器同时登录一个账号，经本机中继同步，全程不按 Sync now：两台手机收到书架并下载书文件；阅读位置在三端之间来回（在哪台读到哪，另一台就从哪打开）；两台手机开着书时桌面翻回别处，手机提示另一台设备的位置，只在点「Go there」时跳过去；三台同时划线互相收到；改完马上切到后台（iPhone）或锁屏（Android）仍然发出；两台手机在后台时桌面写下上千条改动，回到前台后追上；Android 开飞行模式时两边各自改动，联网后汇合；手机带着发不出去的改动被关掉（Android 飞行模式、iPhone 中继不可达），重开并联网后发出；桌面删掉的书从两台手机消失 |
| `ios/phone.e2e.ts`、`android/phone.e2e.ts` | 手机构建（`phone.ts` 的同一组用例）：全新安装的空书架、手机宽度下的布局和设置、手机上列出的内置插件全部启用且代码在运行（编辑主题出现在设置里；只有电脑能用的 Calibre Import 不列出）、各页面和设置里没有快捷键提示，也不提鼠标、拖动、窗口、桌面这些手机上没有的东西、Customize 只列出手机用得到的工具栏且按钮不与重置按钮重叠、页面铺满整个屏幕、整屏截图；几本书的书库里，书架、More 菜单、搜索、Agent、笔记、每个设置页、阅读器的控制栏、目录、对话、选中文字后的菜单和点开标注后的菜单上每个控件的可点范围都够手指点，两个菜单都只有一行、放不下的收进 More，设置里选中项的下划线紧贴文字（`touch-targets.ts`）、设置页的标题只出现一次、主导航在屏幕底部并在多选时让位、手指滚动书架时主导航收起、停下后回来且页面大小不变、顶上的标题说明这一页显示的是什么（书架的全部书或某个合集、当前对话、全部笔记）并能从标题切换合集、笔记页从标题切换高亮、笔记或某本书并从顶上的搜索按钮搜笔记、从 More 菜单导出笔记、Agent 页从标题展开对话列表来切换、搜索和删除对话（全局搜索在 More 菜单里）、左右滑动切换相邻页面（真实手指；到头不动、滑一点又停住会弹回、多选时不切换）、在 Customize 里改到顶部后重启仍在顶部再改回来、在 Customize 里直接加一个页面、预览和底部导航一致、没有封面图的书书名不在单词中间断开、搜索先列书再列命令、没有设置 AI 时 Agent 页和书内对话先说明并能跳到 AI 设置、跳章后的浮条自己消失；书从原生资源协议加载图片、键盘翻页、翻页途中点出的控制栏不会被那次翻页收起、选了字体后逐个换页面颜色正文仍是那个字体、阅读器顶栏在状态栏下方、对话从底部升起、是盖住顶栏和底部图标栏的整页并能返回书里、重启后阅读位置保留；滚动模式默认不显示页眉页脚、正文始终铺满屏幕，在外观里打开后页眉页脚在滚动时让开，停下后正文在页眉页脚处柔和淡出；手指左右滑进、滑出书末的牌记，滚动模式下上推进入、下拉返回。Android 另有：系统返回键先从设置子页回到列表再关闭设置，搜笔记时打开设置则依次关掉设置、搜索、再离开笔记页，软键盘弹出时页面缩到键盘上方、输入框不被挡住 |
| `ios/layout.e2e.ts`、`android/layout.e2e.ts` | 手机各页面的排版（`phone-layout.ts` 的同一组用例，规则在 `layout.ts`）：走遍书架和它的菜单、对话框，Agent、笔记、统计，每个设置页和插件页，阅读器和它的面板，逐屏量出文字重叠、单词断成两截、文字被截断或撑出按钮、行距过紧、差几个像素没对齐、左右边距不等这类毛病，报出是哪一屏的哪几个字。iOS 用英、俄、日文，Android 用英、德、法文，因为大多数问题只在文字比英文长时才出现；`languages.ts` 从应用自己的词典里把用例里的英文名换成那种语言。书名、作者这类内容可以截断，应用自己的文字不可以 |
| `ios/open-with.e2e.ts`、`android/open-with.e2e.ts` | 别的应用把书交给 ReadAware（`open-with.ts` 的同一组用例，`hand-over.ts` 从系统自己的"文件"应用操作）：没有运行时带着这本书启动，运行时直接打开，系统不认识的格式（FB2）也能选到 ReadAware，已在书架上的书只打开、不重复。iOS 走分享面板，另查系统留下的副本会清掉；Android 打开和分享各一遍，另查从最近任务里恢复时不会再打开旧书 |
| `ios/reading-font.e2e.ts` | 手机放下再拿起之后，正文还是不是读者选的字体：一本中文书用分成上百片的霞鹜文楷，逐个换页面颜色（含插件主题）；退到后台、由 `reclaimIosAppMemory` 像系统那样结束 WebKit 的网络进程，回来接着读到新的一节（要用到新的字体分片），再逐个换页面颜色；关书重开。字体按画出来的字宽判断，不看 `font-family` 的名字：字体没加载成功时名字照样是对的 |
| `ios/app-store.e2e.ts` | App Store 版独有的行为（[App Store 版](../features/app-store.md)）：第一次向 AI 服务发送文本前先问，拒绝时一个请求都不发，同意后不再问；登录方式里 Apple 排在最前；套餐页显示 App Store 的价格、条款和恢复购买（价格来自 `ios/plans.storekit`，由注入的 `ios/app-store.m` 开一个 StoreKit 测试会话），中继不认的交易不会说成已生效；`readaware://plugins/<id>` 打开市场里的那个插件，能发出举报，已下架的不列出 |
| `ios/keyboard.e2e.ts`、`android/keyboard.e2e.ts` | 软键盘弹出时正在输入的地方都看得见（`keyboard.ts` 的同一组用例，用真实触摸点输入框，把元素涂成固定颜色后在设备截图上找，键盘或它上方的工具栏盖住都会失败）：设置页最底部的输入框升到键盘上方；进入 Agent 页不自动弹出键盘，点输入框后底部导航让开、输入框紧贴键盘，收起后导航回来；点一下笔记页顶上的搜索按钮键盘就出来、可以直接输入，收起后导航回来；Agent 页从标题展开对话列表时不弹键盘，点搜索框后整个列表都在键盘上方，再点标题收起；书内对话的输入框紧贴键盘、顶部的返回按钮不动、收起键盘后回到原高度、返回书里位置不变；跳章后写笔记（「Back to page」浮条不盖住输入框）和书内搜索 |
| `ios/tablet.e2e.ts` | iPad 独有的情形：电脑的宽布局加上手机的软键盘。在书里写笔记，键盘弹出、正文重排后笔记框仍开着、在键盘上方并引用那段原文，写完能在笔记页看到。只在平板模拟器上跑：`READAWARE_E2E_IOS_DEVICE="iPad Pro 13-inch (M4)" bun run test:e2e:ios tablet` |
| `ios/safe-areas.e2e.ts`、`android/safe-areas.e2e.ts` | 状态栏、刘海、底部横条和 Android 导航栏挡不挡得到界面（`safe-areas.ts` 的同一组用例，深色应用配浅色系统，竖屏和横屏各走一遍，Android 用三键导航）：页面铺满整个屏幕；状态栏时钟在深色页面上看得清（读截图像素）；书架、Agent、笔记、阅读统计；多选栏和批量编辑；More 菜单、标签管理、搜索面板、书的菜单和详情；设置、设置里的下拉菜单、导出备份；阅读器的正文、顶栏和底栏、提示消息、目录、笔记、外观、聊天、选中文字后的菜单；逐句阅读的进度标签；读完页；书开着时转屏，正文仍避开两侧 |

AI、插件和同步的用例不连外网，换成本机的假服务：

- `fake-model.ts`：OpenAI 兼容的模型服务，应用通过 "Custom" 提供方连它，走产品自己的请求路径。用例逐条
  编排回答，没编排的请求记下来并回错误，所以用例不会靠没写过的回答通过。一条回答可以设 `delayMs`，像真实
  模型那样过一会儿才答。`ai.ts` 负责连接和区分应用发出的各类请求。
- `fake-web.ts`：插件访问的网络服务（RSS 源、语音合成、书目），记录应用请求了什么。只连固定公网地址的
  插件（Open Library）用 `routeOrigins` 把这些源改到它上面：隔离实例里，`apps/web/src/platform/origin-routes.ts`
  在插件的网络授权批准公网地址之后，把请求送到本机。其他启动方式下不改写任何地址。
- `fake-webdav.ts`：内存里的 WebDAV 服务器，实现同步客户端用到的那部分 RFC 4918（含按 `Destination` 和
  `Overwrite` 处理的 MOVE），带 Basic 认证；用例可以让它整体回 503（宕机）、
  再接受若干请求后回 503（`allowance`，像坚果云的配额）或换密码。WebDAV 插件把书文件先写到
  `staging/` 再整个 MOVE 到位，`moved` 记下每次成功的 MOVE；`FakeWebdav.start(…, { move: false })` 是不支持
  MOVE 的服务器（回 405），插件改用直接 PUT。

### 网络故障与崩溃

同步的故障用例在应用和同步服务（本机中继或假 WebDAV 服务器）之间放一个故障代理，再按 pid 杀掉自己启动的实例：

- `fault-proxy.ts`：Bun 写的 HTTP/1.1 代理，直接在 socket 上收发，因为要模拟的故障发生在响应之下。每台设备
  一条 lane（自己的端口），设备的中继地址指向它（`launchReadAware({ relay: lane.origin })`），所以故障只打在
  一台设备上。`lane.inject(match, fault, { times })` 让之后匹配方法和路径（含查询串）的请求遇到一个故障：
  `status`（代理直接回这个状态码，带上服务器自己的 CORS 头，可加 `Retry-After`）、`reset`（转发前断开，
  服务器没收到）、`lose-response`（服务器已经处理并提交，回答在路上丢了）、`truncate`（回答的正文只发一部分，随后按序关闭连接）、
  `delay`、`hold`（在转发前或服务器回答后停住，直到 `release()`，用例趁这时杀掉应用）。`lane.offline = true`
  切断这台设备的所有连接并拒绝新连接，中继的 WebSocket 门铃也一起断。`lane.chaos({ seed, rate, faults })`
  按固定种子随机抽故障，供 soak 用。`lane.log` 记下每次交换和它遇到的故障，用例据此断言应用请求了什么
  （例如续传只重取了第 1 个分片）。
- `crash.ts`：`crash(app)` 用 SIGKILL 杀掉实例，没有退出钩子、没有最后一次写入，像断电或强制退出。它只杀
  这个用例启动的隔离实例：先核对 pid 属于这个 profile、进程正是 e2e 构建的二进制，否则拒绝。
  `crashAndRelaunch(app)` 杀掉后在同一个 profile 上 `restart()`。
- `faulty-sync.ts`：`FaultyRelay.start()` 在自己的地址上起一个本机中继，前面放代理，`device(name, options)`
  启动一台走自己 lane 的设备（`Device`：`connect`、`syncNow`、`crashAndRelaunch`、`restart`）。中继不在
  `E2E_RELAY_ORIGIN` 上，所以这些文件能和 `sync-account.e2e.ts` 及彼此并行。`commit(app, …drafts)` 经应用的
  领域入口（`commitDomainEvents`）提交改动，和命令走同一条路径，原生侧照常校验；`libraryState(app)` 用应用
  自己的命令读出书、批注、书签和书单（带 id，重复的记录会显出来）；`expectConverged(devices)` 等到每台设备
  没有待发送的改动、没有在补取检查点之前的日志、书库完全相同，再核对每台的投影等于重放它自己的日志
  （`verify_projections`）。WebDAV 只在按 Sync now 时同步，传 `nudge` 让它每轮按一次。
- `webdav.ts`：WebDAV 插件的设置页、Sync now 和连接步骤，`sync.e2e.ts` 和夜间的 WebDAV 套件共用。
- `large-book.ts`：当场生成大于一个分片（8 MiB）的 EPUB，供续传用例用。

`sync-faults.e2e.ts` 在每个 PR 里跑：一次推送的回答在中继提交后丢失，改动只到达一次、不重发；中继回 429
并给出 `Retry-After` 时，按它给的时间重试而不是等退避；503 和断开的连接让同步带着原因失败，下一次补上；
断网的设备回来后自己追上；上传的回答在路上时应用被杀，回来后不重复发送。其余场景在夜间层。

### 系统面板

隔离实例从不弹出系统面板，合成事件也碰不到它。应用在原本要弹出面板的那一行改问 Understudy 的
stand-in，由用例代答：选了哪些文件、哪个文件夹、存到哪里，或是取消。这一行之前的请求和之后对结果的处理，
都和用户操作时一样。其他启动方式下 stand-in 不存在，面板照常弹出。

- 原生侧的三个面板在 `src-tauri/src/stand_ins.rs` 里问：macOS 选书面板（`book_files_pick`）、选文件夹
  （`folder_dialog::pick_folder`，导入文件夹和批量导出都用它）、保存面板（`save_targets::choose`，导出书、
  诊断包、全部数据和完整备份都用它）。
- 页面里的对话框统一从 `apps/web/src/platform/native-dialog.ts` 打开（`open`、`ask`）。dependency-cruiser
  的 `dialog-plugin-only-in-native-dialog` 规则禁止别处直接引入 `@tauri-apps/plugin-dialog`，新加的对话框
  不会绕过它。
- 用例先排好答案再操作：`app.standIns.queue("dialog.open", [path])`，`null` 表示取消；之后用
  `app.standIns.waitForRequest(kind)` 核对应用请求了什么。没有排好答案的请求会等用例用 `respond` 回答，
  30 秒后失败。在命令行里驱动时用 `bun run understudy answer dialog.open '["/path"]'`。

交给系统其他部分的东西也不会真的出去，用例跑着时不会打开用户的浏览器和访达，也不会改用户的剪贴板：

- 打开链接（`opener.url`）和在访达中显示（`opener.reveal`）同样问 stand-in，页面里走
  `apps/web/src/platform/native-opener.ts`（`opener-plugin-only-in-native-opener` 规则），原生侧走 `stand_ins.rs`。
- 复制的文字由 `clipboard.ts` 收下，`copiedTexts(app)` 取出。
- 插件市场和插件举报由 `marketplace.ts` 代答（`standInForMarketplace`），只在调用它的用例里。
- 拖放由 `drag.ts` 合成 HTML 拖放事件，走应用自己的处理。

账号同步用真的中继而不是假服务：`local-relay.ts` 在 `apps/relay` 里运行 `wrangler dev --local`（和那里的
`bun run dev` 一样，workerd 加本地 D1、Durable Object 和 R2），状态放在一次性临时目录，启动前应用全部 D1
迁移。登录链接的 token 直接回给应用（`MAGIC_LINK_ECHO`），连接对话框会自动填上；用空的 `--env-file`
代替 `apps/relay/.dev.vars`，开发者本机的计费和管理密钥不会被加载。它监听固定地址 `127.0.0.1:8796`
（`E2E_RELAY_ORIGIN`），harness 启动前端时通过 `VITE_READAWARE_RELAY_URL` 把这个地址交给应用，所以同一时间
只能有一个用例文件使用它。`relay.halt()` 停掉 Worker 但保留状态，`relay.resume()` 在同一份状态上重新启动，用来模拟中继暂时不可用。

`apps/desktop/e2e/ui.ts` 放共用的步骤：书架上找书（网格和列表两种布局）、打开书并等书架淡出、
显示阅读器顶栏（空格键会切换它，所以先检查再按）、开关侧栏、读顶栏的页码、跳到 *Refactoring* 第 3 章、
打开设置的某一页、打开和关闭书的详情。`sync.ts` 放两种同步共用的步骤：读同步页的标题和下面那行说明、按 Sync now 直到没有待发送
的改动、检查存储里有没有明文。

### 手机构建

`apps/desktop/e2e/mobile.ts` 是手机的 harness，`understudy.ios.config.ts`、`understudy.android.config.ts`
把它交给测试运行器：

- 测试只用自己的设备，首次使用时创建：iOS 模拟器 "ReadAware E2E"（iPhone 17 Pro，最新的 iOS 运行时），
  Android 虚拟设备 `ReadAware_E2E`（`android-36` arm64 镜像、pixel_7，控制台端口 5580，开发用的模拟器
  从 5554 开始）。两者都无窗口运行，开发用的模拟器和手机不受影响。
- `READAWARE_E2E_IOS_DEVICE="iPhone 17"` 换一种 iOS 设备，并为它单独创建模拟器，可以和默认的那台同时跑。
- 手机工程按应用的真实身份 `com.readaware.app` 生成，没有隔离 profile。每个 `describe` 重新开始：iOS 上
  卸载再安装，Android 上清空应用数据。
- 书用宿主机上的 `ra init`、`ra import` 预置：iOS 模拟器的应用容器就是 Mac 上的目录，直接写进
  `Library/Application Support/com.readaware.app`；Android 上先在临时目录建好书库，再用
  `copyIntoApp`（`adb push` 加 `run-as cp`）放进应用数据目录。
- iOS 实例用 `-AppleLanguages (en)` 固定英文界面；新建的 Android 虚拟设备默认就是 en-US。
- Understudy 的点击是页面里合成的事件，不会弹出软键盘，也按不到系统按键。Android 上要真实触摸或系统返回键时，
  用 `mobile.ts` 的 `tapAndroidScreen`（`adb shell input tap`，按页面的 CSS 像素乘设备像素比换算）和
  `pressAndroidBack`（`KEYCODE_BACK`）。
  iOS 上用 `tapIosScreen` 和 `swipeIosScreen`：`simctl` 没有触摸命令，由 AXe 发送（`brew install cameroncooke/axe/axe`）。模拟器连着
  Mac 键盘时不弹软键盘，所以启动时带 `screenKeyboard: true`，把 `ios/soft-keyboard.m` 编成的动态库载入应用。
  其他进程的画面（分享面板）AXe 看不见，只能按位置点。
  触摸不要落在键盘上：按到麦克风键会弹出系统的 "Enable Dictation?"，它挡住之后所有的触摸，重启应用也不消失，
  直到有人点掉。
- 按钮被状态栏或刘海挡住时，合成的点击照样点得到，所以遮挡不能靠点击发现。`safe-areas.ts` 的 `coveredBySystem`
  改为量位置：列出当前画面上伸进安全区的按钮、文字和浮层，要求一个都没有。新增一个手机上能到的画面时，在这组
  用例里打开它并调用 `expectClear`。
- 由别的应用启动 ReadAware 时，启动选项 `startedBy` 给出那个动作，驱动照常连上（iOS 上会话文件的位置经模拟器的
  `launchctl setenv` 传给应用）。
- 跳章后的"回到原处"浮条会盖住页面最下面几行约 8 秒。`selectPassage` 要选的字被它挡住时先点 "Stay here"；自己写
  点击时同样要处理。
- 中途杀掉的测试可能把 Android 模拟器留在飞行模式；`launchReadAwareOnAndroid` 每次启动都会恢复联网。
- 转屏用 `turnIos`、`turnAndroid`。`simctl` 没有转屏命令，所以 iOS 上启动时带 `turns: true`，把 `ios/turn.m`
  编成的动态库载入应用，由它在收到通知后请求系统转屏；Android 改系统的 `user_rotation`，应用要在前台。
  转过屏的用例结束时要转回竖屏。
- Android 构建需要 SDK、NDK 和 JDK 21：取 `ANDROID_HOME`、`NDK_HOME`、`JAVA_HOME`，没设时用 Homebrew 的
  默认位置（`/opt/homebrew/share/android-commandlinetools`、其中最新的 NDK、`/opt/homebrew/opt/openjdk@21`）。
- 手机上连按两次方向键只翻了一页（推测是翻页动画期间的按键被丢弃，没有核实），用例每按一次就等新的一页
  出现。控制栏显示时第一次按键只收起控制栏。阅读位置用"哪段内容在视口里"判断：进度滑块的页码按位置估算，
  和实际翻过的屏数对不上，有的书顶栏只显示章节名。
- 同步用例用 `relay` 选项把开发用的中继覆盖（`read-aware-sync-relay-url`）在启动前写进书库的 `app_kv`：手机包
  是生产模式打包的前端，只认这个覆盖。iOS 模拟器和 Mac 共用回环地址（`IOS_RELAY_ORIGIN`）；Android 用
  `10.0.2.2`（`ANDROID_RELAY_ORIGIN`），走模拟器的虚拟网络，所以飞行模式真的断开它，`adb reverse` 隧道做不到。
  `mobile.ts` 另有切到后台、回到前台、锁屏和解锁、飞行模式的步骤；模拟器没有 Home 键和飞行模式，iPhone 用打开
  另一个应用代替切后台，用停掉中继代替断网。
- `understudy.devices.config.ts` 依次构建桌面、iOS 和 Android 三个包，测试目录是 `e2e/devices`，同一时间只跑一个文件。
- 测试运行器开始时如果设备没开，`prepare` 启动它，跑完再关掉；设备原本开着就保持原样。直接用 `bun test`
  跑单个手机文件时，设备留着不关，方便反复运行。

写新用例时注意：

- 选择器是严格的，同名的按钮（Notes、Medium、Author、Delete 等）要限定在所在的 group、region 或 dialog 里。
- 断言效果，不断言控件状态：排序看书的先后位置，字号看 iframe 里的计算样式，主题看根元素的 `data-theme`。
- 不写 `sleep`。元素用重试断言，页码、计算样式这类值用 `expect(async () => { … }).toPass()`。
- `restart()` 返回新实例，要写成 `app = await app.restart()`；继续用旧实例会得到 `understudy/retired` 错误。
- 隔离实例的页面报告自己有焦点（`document.hasFocus()`），阅读时长这类只在用户看着时才计数的功能照常工作。

## 夜间层

多设备同步的重场景不放进每个 PR：每个场景要启动两到四台实例、等它们收敛，有的要上千条改动或几十 MiB 的
书，soak 本身就要几分钟。它们在 `apps/desktop/e2e/nightly`，由 `understudy.nightly.config.ts` 交给测试运行器
（同时跑 2 个文件，单个用例时限 5 分钟），命令是 `bun run --cwd apps/desktop test:e2e:nightly`，也可加文件名
过滤。`.github/workflows/e2e-nightly.yml` 每天 02:41（UTC）在 macOS runner 上跑一遍，也能手动触发；准备步骤
与 `ci.yml` 的 `e2e` job 相同，同样一次一个文件，失败时上传各实例的 `app.log`（artifact
`e2e-nightly-failures`）。每个 PR 只跑 `sync-faults.e2e.ts`，每种故障各一个代表场景。

划分的依据是耗时和它保护什么：一个 PR 改坏的多半是常见路径（丢失的回答、429、断网、上传中崩溃），这些在 PR
里就能发现；夜间层查的是这些路径组合起来、量大、时间长时才出现的问题，晚一天发现可以接受，不值得让每个 PR
多等几分钟。

| 文件 | 覆盖内容 | 本机耗时 |
| --- | --- | --- |
| `sync-large-book.e2e.ts` | 20 MiB 的书（3 个分片）：上传某个分片时应用被杀，回来后从这个分片续传；上传连接在中途断开，从断开的分片继续（同步状态显示等待发送 1 个文件）；文件还在下载时打开书，文件到齐后打开；下载的回答只发了一半，书显示打不开并可重试，重试时只重取这个分片；下载某个分片时应用被杀，回来后从这个分片续下 | 约 35 s |
| `sync-conflicts.e2e.ts` | 三台设备离线时改了同样的东西，按 `docs/architecture/sync-engine.md` 的规则汇合，并在界面上可见：一台还没看到合并时删掉副本，保留的书和写在副本上的笔记都在；同一条笔记在两台上改，留下后改的，一台改另一台删则删除；高亮改色对删除、书签改名对删除；书放进另一台已删除的书单，书留在书架上、不在任何书单里；两台各加 40 个标签，合起来 80 个都保留（超过单台能加的 64 个，之后再加被拒，删除照常）；一台删书时另一台给它写笔记，书和笔记都没了 | 约 39 s |
| `sync-backlog.e2e.ts` | 一台离线期间另一台写了 3000 条改动：回来后拉取遇到 503 的一页、断开的一页，拉到一半时应用被杀，重开后全部收下，书架显示最终状态；发布检查点时应用被杀，重开后发布一次，后加入的设备从检查点开始（先下载快照，第一次拉取从 3001 之后开始），再在后台补齐之前的日志；一台把另外两台都登出，其中一台当时离线、带着没发出的改动，回来后显示需要重新登录，改动留在本机、没有到达其他设备 | 约 74 s |
| `sync-webdav.e2e.ts` | 两台设备经故障代理连同一台不支持 MOVE 的 WebDAV 服务器：书文件改用直接 PUT 写到位（不留暂存文件），另一台能打开；同时按 Sync now，两边的改动都到；服务器存下一批改动但回答丢了，这批改动只应用一次；同步途中服务器改了密码，同步提示用户名或密码不被接受，两台换上新密码后汇合，没有丢失 | 约 12 s |
| `sync-restore.e2e.ts` | 已连账号的设备恢复完整备份后同步（恢复是合并，见 [完整备份](../features/full-backup.md)）：另一个从未同步过的书库的备份恢复进来，书、书文件和笔记到达另一台设备，恰好一份，即使这次上传的回答丢了；设备恢复自己较早的备份时，合并 0 条历史，之后在别处删掉的笔记不会回来 | 约 45 s |
| `sync-soak.e2e.ts` | 三台设备随机改书库（笔记、高亮、书签、星标、评分、标签、书单的增删改，三台同时进行），每条 lane 有四分之一的请求遇到随机故障（502、503、带 `Retry-After` 的 429、断开、回答丢失、回答截断、延迟），设备不时断网几秒，中途杀掉一台再重开；之后停掉故障，三台书库相同、投影等于重放日志，书架上书单和书的星标与书库一致。种子打印在输出里，`READAWARE_SOAK_SEED` 重放同一序列，默认每天换一个；`READAWARE_SOAK_SECONDS` 设改动持续多久（默认 180） | 约 4 分钟 |

每个 PR 的 `sync-faults.e2e.ts` 本机约 44 s（文件内用例时间），整个 `bun run test:e2e` 并行跑时增加的墙钟时间
小于这个数；CI 一次一个文件，增加约 1 分钟。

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

以下是 2026-12-19 合入 main 后处理的，原来都记在"已知问题"里，对应的 `test.todo` 和用例里的绕行都已改成
普通断言。每个修复都先确认新用例在修复前失败。

- 书签有时用错章节名。阅读位置的"当前章节"取页面上最后开始的那个目录项，停在章首页时，书签会以页面下方
  开始的小节命名。全新 profile 上阅读字体 Inter 在第一次排版之后才下载好，换字体后章节重排，那个小节可能
  已经被挤到下一页，所以只是偶尔出错（修复前 8 次失败 1 次）。现在阅读位置另外带上页面第一个可见字符所在的
  目录项（`ReadingLocation.startHref`），书签按它命名（`reading-engine-adapter.ts`、`reader-bookmarks.ts`）。
  修复后连跑 25 次通过。
- 按 Escape 会把所有打开的浮层一起关掉。`Dialog`、`Popover`、`Select`、`DropdownMenu`、`Sidebar`、`Palette`
  和设置对话框各自监听 Escape，在设置里关一个下拉菜单或"新建提醒"对话框，设置也跟着关。现在它们共用一个按
  打开顺序排列的栈，一次只关最上面一层（`packages/ui/src/lib/escape-layers.ts`）。
- 刚切换阅读模式就关外观弹层（Escape 或点击别处），弹层不关，还弹出 "Something went wrong"。阅读模式是引擎
  的一部分，切换时同一阅读会话里的引擎重新打开，约 60–90 ms 内阅读器不是 ready，面板被解绑，关闭请求被拒。
  现在读者自己的面板操作会等这本书的面板重新绑定后再执行，不等待的调用方仍被拒绝
  （`ReaderPanelsService.whenAttached`、`useReaderPanels.ts`）。
- WebDAV 密码填完立刻点 Connect，连接失败。密码在失去焦点时保存，保存触发 `plugin-storage-changed`，正在
  打开的同步通道被作废（日志 "Sync transport retired while opening"）。现在打开通道前先等这个插件还在进行的
  设置写入，读插件密钥时也等同一个键上的写入（`transport-registry.ts`、`secret-store.ts`）。
- 点 "New conversation" 后立即发送的消息落进上一个会话。切换要等新的选择存好才显示，现在先显示新会话，
  保存失败再退回（`global-thread.ts`）。
- 重新打开书时，已经问过的 "Ask AI about this" 段落又作为待发附件回来：书内对话每次挂载都重新采用最后一次
  请求。现在每个请求只被采用一次（`askAiAdoptedIdAtom`）。
- iOS 书页里的部分字体 face 处于 "error"：字体文件原来以 `blob:` URL 提供，由 WebKit 的网络进程保管；iOS 在应用
  退到后台后会结束这个进程，地址随之失效，之后才加载的 face 全部出错，正文退回默认字体（2027-01-01 复现并修复）。
  现在字体由原生侧存成文件，从 `rablob://localhost/reading-font/…` 读取（`reading_fonts.rs`、
  `curated-font-faces.ts`），换页面颜色也不再重写 `@font-face`。`ios/reading-font.e2e.ts` 覆盖。
- 运行时回归套件在测试页卡死时会一直等下去（上面那个卡死就是这样表现的）。现在测试页 60 s 不响应即失败，
  并报告最后在跑的套件（`run-runtime-regressions.ts`）。

同步用例（2026-12-19）发现的问题：

- WebDAV 同步出错时，状态行、Sync now 失败的提示和连接对话框用的是官方中继的文案。服务器宕机或连不上时提示"会自动重试"，但
  WebDAV 只在按 Sync now 时同步，不会重试；服务器拒绝密码时提示"同步会话已过期，请重新登录"，但 WebDAV
  没有登录，密码在插件设置里。现在错误文案按同步后端区分（`describeSyncErrorCode`、`describeSyncError`），
  插件传输的网络、服务器、限流、认证和检查点几类错误有自己的文案，8 种语言都有（单元测试
  `sync-errors.test.ts`、`sync-failure-copy.test.ts`）。两个用例在修复前都失败。
- 在 CI 的 macOS runner 上，WebDAV 插件设置在启动后约 3 秒打开，那时插件还在激活。激活会换掉插件数据的
  revision，已经打开的设置表单只认打开时的 revision，又没人通知它，于是之后填的地址、用户名和密码都被拒
  （"Reopen plugin settings after an update"），读者得关掉设置再打开才能保存。现在 revision 可以订阅，
  插件设置页在 revision 换掉时按新 revision 重建表单，和插件存储变化时一样（单元测试
  `plugin-data-access.test.ts`）。本机启动快，这个窗口不到一秒，所以只在 CI 上复现。
- 上一条修好后，CI 上同一个用例又失败了一次，这次是激活本身还没结束：激活期间插件设置的写入一律被拒
  （"Plugin data is being updated"），表单却照样能填，Connect 也能按，于是 Connect 打开传输时读到空地址。
  现在插件数据更新期间设置表单只读，自动保存暂停，期间留在表单里的修改（包括失焦才保存的密码字段）在解锁的
  那一刻由更新后重建的表单写入，Connect 也等更新结束（单元测试 `plugin-form-lock.test.tsx`）。本机上把
  WebDAV 插件的激活人为拉长 4 秒可以稳定复现，修复后 `sync.e2e.ts` 全部通过。
- 让 Agent 打开一本书，它打开后的那句回答丢了。会话的回合由发出它的页面持有，页面卸载时停掉回合；
  open_book 让阅读器替换了 Agent 页面，Agent 自己把自己的回合停了。假模型立刻回答，本机上回答赶在页面
  卸载前到，CI 上赶不上；真实模型要几秒，所以每次都会丢，离开会话去别的页面或别的书时还在来的回答也一样。
  现在每个会话正在进行的回合放在页面之外（`live-turns.ts`），离开会话不再停掉回合，只有停止、清空或删除
  会话会停；之后打开的页面显示这个回合，回合提交后重新读取会话。`agent.e2e.ts` 里模型在 open_book 之后
  过两秒才答，修复前失败。

补回归用例时（2026-12-19）发现的问题：

- 阅读器的聊天和目录侧栏不滑动，只淡入淡出；对话框也没有上浮和缩放。Tailwind v4 把 `translate-*`、`scale-*`
  写到单独的 `translate`、`scale` 属性，过渡列表却还写着 `transform`。现在过渡列表写的是实际变化的属性，
  `bun run lint` 里的 `check-transition-properties.ts` 拒绝 `transition-[…transform…]` 配
  `translate`/`scale`/`rotate` 工具类的写法。
- 隔离的后台实例复现不了两个 WebKit 问题，所以没写成 e2e：重开聊天时 focus 把整个覆盖层横向卷走
  （3238e8a0，后台窗口里 focus 不卷动），以及 ChoiceGroup 在 flex 列里每次重排把 legend 的高度再算一遍
  （e0ee7baa，把修复撤掉后高度也不变）。两处的修复还在，用例在修复撤掉时也会通过，留着没有意义。
- 手机套件的"阅读器顶栏在状态栏下方"在 safe-area 变量为 0 时失败（iOS 上验证过），但 Android 上把原生的
  insets 桥接撤掉也通过：android-36 的 WebView 自己报告了 safe-area insets。桥接是为没有这项支持的旧
  WebView 准备的，这台测试设备上测不到它。

接入系统面板时（2026-12-20）发现的问题：

- 全新实例里恢复完整备份会失败，报 "Data changed or failed verification while preparing the backup"。选好备份文件后，原生侧把整个
  数据库的 revision 记进计划（`backup_plan_revision.rs` 对所有表求哈希），合并前再核对；而计划一结束，
  前端就放开了同步、插件数据和领域写入的屏障，用户确认汇总期间，启动约 20 秒后的插件更新检查写了两条
  `app_kv`，`context_bundle_source_clock` 也跟着变。重新选一次文件就能恢复，所以手动验收没发现。已修：
  屏障从计划起一直持有到恢复提交或取消（`backup-target-reservation.ts`）。确认期间用户自己的改动以
  `backup/busy` 被拒并提示；应用自己的后台记账（插件更新检查、市场镜像、交给原生壳的文案）改用
  `localKV.setItemAfterBackup`，等恢复结束再写，不再弹"Change not saved"。`files.e2e.ts` 的恢复用例在确认
  汇总时从页面写一条这样的记账，复现了这个问题。
- 隔离实例会联网：插件更新检查直接请求 GitHub 上的插件市场（`marketplace.ts` 的 `SOURCES`），不经过任何
  假服务。

同步故障用例（2026-12-22）发现的问题：

- 中继回 429 时，应用没有按 `Retry-After` 重试，而是等自己的退避（第一次失败后 10 分钟）。页面跨源读中继，
  只看得到暴露的响应头，中继没有暴露 `Retry-After`。现在中继在 `Access-Control-Expose-Headers` 里加上它，
  老客户端只是多读到一个头（`apps/relay/src/router.ts`，单元测试在 `relay.test.ts`）。
  `sync-faults.e2e.ts` 的 429 用例在修复前失败。
- 同步失败后，失败前已经拉下来的改动不显示。拉取按页逐页提交，但书架重载、重复书合并、会话和偏好的刷新
  只在整轮同步成功后进行；一轮在拉下一些页之后失败（后面的页失败、推送失败但照样拉取后再抛出、检查点被中继
  暂时拒绝），书架仍是旧的，下一轮又没有新东西可拉，于是一直不变：离开期间别处写了 3000 条改动的设备，拉到
  一半被杀、重开后发布检查点失败，书架上的书一直是未加星标，而其他设备和它自己的存储都是已加星标。现在同步
  引擎在每页（以及恢复的检查点）落地时报告，调度器在有东西落地的一轮之后都通知界面，不论这一轮成功还是失败
  （`sync-engine.ts`、`sync-scheduler.ts`，单元测试在 `sync-engine.test.ts`、`sync-scheduler-cadence.test.ts`，
  后者在修复前失败）。`sync-backlog.e2e.ts` 的第一个用例在修复前失败。
- CI 上 `sync-account.e2e.ts` 的三个用例失败，本机通过，都是用例的问题：恢复包和"书库已在 2 台设备上"的提示
  只显示 6 秒，用例在连接的其余步骤之后才去找，CI 上已经消失，现在在提示出现的那一步检查；第三台设备打开书时
  书已经在第 3 章（上一个用例里另一台在那里划线），在目录里点第 3 章什么也不记录，只在与"采用同步来的位置"
  赛跑时偶尔记下，于是第一台的第 1 章才是最新位置，现在第三台先回到第 1 章再去第 3 章。本机用
  `taskpolicy -c background` 降低优先级可以复现。

按覆盖率补用例（2026-12-29）发现的问题，都已修复，各有用例：

- 设置里检查书库的按钮不打开检查结果。
- 书单改名时按 Escape 会连书单一起离开；作者改回自动值后书架仍显示改过的；批量编辑里打开评分菜单就提前提交了表单
  （菜单按钮没有写 `type="button"`，现在由 lint 检查）。
- 书的菜单开着时指针移开那一行，菜单的按钮随之消失；阅读器翻页进入另一章时顶栏不收起。
- 回答写完的那一刻，正开着的"打开链接"确认框消失。
- 插件表单里的数字超出范围时没有提示：浏览器自己的检查先拦下了提交。
- 安装插件的询问刚出现就选定一本书，选择会被重置回所有书。
- 逐句阅读时，当前这一句已有标注的话，点它会叠出两个菜单；句子菜单开着时按 Escape 直接退出了模式。
- 在字体列表里移除导入的字体，确认框被列表盖住，点不到确认。
- 插件加进菜单、"自定义"、快捷键和搜索的条目按启动完成的先后排，每次打开应用顺序都可能不同（由 `bun run shots` 发现）。
- 点"高亮"后、保存完之前选中另一段文字，保存一完成，新的选区也被取消。

## 界面拍照对比

`bun run shots`（`apps/desktop/scripts/shots.ts`）走遍应用的页面，每个画面拍一张，写成 `target/shots/index.html`：
变了的排在前面，前后两张并排，变化处有框。它给人看，不判定对错，也不进 CI；手机用例自己的排版检查照旧会报错。

| 要做什么 | 命令 |
| --- | --- |
| 桌面、iOS、Android 都拍，和上一次拍的对比 | `bun run shots` |
| 只拍其中几个 | `bun run shots desktop ios` |
| 和某个提交对比 | `bun run shots --against HEAD~3` |
| 换语言和主题 | `bun run shots --looks en,ja-dark` |
| 用已有的图重写网页 | `bun run shots --report` |
| 做一页带说明、可以直接发给人的对比 | `bun run shots desktop --against HEAD~3 --looks zh-Hans --notes target/shots/notes/<名字>.json` |

- 默认拍三种样子：英文、中文深色、德文。德文的词最长，中文断行不同，两种主题都能看到。手机上最多三种。
- 图按提交存在 `target/shots/sets`，有未提交的改动时另存一组，同一版本重拍会覆盖，同一版本拍别的设备或语言会并进去。`--against` 的那个提交没有所要设备和语言的图，或者
  拍图的用例后来改过时，
  在 `target/shots/source` 建一个工作副本，放上现在的用例，构建并拍完再删掉，所以两边走的是同样的页面。
- 给人看改了什么，不要另写网页：用 `--notes`。文件里写标题、每处改动的说明和画面的名字（格式见 `scripts/shots-notes.ts`），
  得到 `target/shots/<名字>.html`：只有点名的画面，有弹窗时只截弹窗，点开可以在原位切换前后，图都在文件里。
  改文字不用重拍，加 `--report` 几秒就好。
- 桌面走的页面在 `e2e/shots/desktop.e2e.ts`，插件自己的页面（有内容时的样子）在 `e2e/shots/plugins.e2e.ts`，手机的在 `e2e/phone-layout.ts`。加了新页面就在那里加一步 `look("名字")`，
  名字是前后两张配对的依据，不要随意改。
- 同一版本拍两次应该没有变化。输入光标、按钮的提示气泡和转圈不拍，手机状态栏的
  时间和电量、对话的日期、数据目录的名字都固定。
  别的地方变了，多半是应用自己不稳定：插件条目每次启动顺序不同，就是第一次跑时这样发现的。

## 量覆盖率

`bun run test:e2e:coverage`（`apps/desktop/scripts/e2e-coverage.ts`）打一份带计数的前端，跑桌面用例，把结果写到
`target/e2e-coverage/report.md`：每个功能区走到了多少，以及**没有用例按过的控件**和没有走到的函数，都带文件和行号。
`--report` 用上一次的数据重写报告。判断该补什么先看控件清单：百分比高不代表按钮都按过。

- 用 Istanbul 在打包时插入计数（`apps/web/build/count-coverage.ts`，只有这条命令打开），因为 macOS 和 Linux 的
  webview 是 JavaScriptCore，V8 自带的覆盖率只在 Windows 和 Android 上有。
- 每个动作和断言之后取一次计数（`e2e/coverage.ts`），所以重启、刷新之前走到的也算。
- "控件"指直接写在 `onClick={() => …}` 这类属性里的函数；传进来的命名函数算在函数里。
- 不计入：worker 里的代码、阅读引擎 foliate-js（由阅读器运行时套件覆盖）、Rust。只在手机、Windows 或
  App Store 版本里出现的控件在 macOS 上走不到，会一直列在清单里。

## 没有覆盖的部分

- 系统面板本身：stand-in 替掉的正是弹出面板的那一行，所以 macOS 选书面板的预热和复用
  （`mac_open_panel.rs`）、面板的样子和交互不在用例里。
- 交给系统其他应用的操作：链接和 Reveal 只核对交出去的是什么；用关联的应用打开插件资源没有用例（确认后真的会
  打开应用）。
- 同步里需要外部服务或账号状态的部分：Google 和 GitHub 登录（要走系统浏览器和 OAuth 提供方）、额度和付费
  方案、中继会话过期后重新登录。
- 会影响系统的功能：开机启动、系统词典、通知的实际弹出、闹钟（会在跑用例的机器上弹通知并响铃；停止和稍后提醒
  由 `AlarmRinger.test.tsx` 覆盖）、把图片复制到剪贴板。
- 移动书文件时的暂停和继续：用例里的书太小，来不及按。
- 手机上的触摸手势（滑动翻页、长按菜单）：Understudy 只合成 DOM 事件，不合成触摸。手机用例只覆盖手机构建
  特有的部分，功能本身由桌面用例覆盖。
- 设备之间时钟不同步时的阅读位置：Understudy 没有在页面脚本之前注入代码的钩子，WebContent 进程的时钟也不能
  单独设置。页面加载后再替换 `Date.now` 改不到事件的 HLC 戳：`domain-events.ts` 在模块加载时用
  `createHlcClock()` 建好时钟，拿的是原来的 `Date.now`；原生侧暂缓超前过多的事件时用的是系统时钟。这样写出的
  用例证明不了它想证明的事。时钟回拨、超前和校正由 `hlc.test.ts` 和 `crates/store` 的同步模型测试
  （`sync_model_tests.rs`，每台设备有自己的时钟偏移，可以中途改）覆盖。
- 真机上的运行：CI 在 macOS、Linux 和 Windows 上跑桌面套件，手机套件和三端同步套件只在本机跑。iPhone 的
  锁屏没有覆盖（模拟器不能锁屏，用切到后台代替），真机上系统挂起应用的时机也和模拟器不同。

## 符合设计、用例绕开的行为

- 全新 profile 上第一次打开书时，阅读字体从网络下载到之前先用回退字体排版，下载好后章节重排（约 0.4 s）。
  阅读器显示书时从不等网络。重排把选中的段落挪走时，选区和笔记编辑框随之收起，这符合"位置变了就放开段落"的
  规则；`reader-tools.e2e.ts` 的笔记用例在翻页到达的第 2 页上选字，避开这次重排。
- 同步进行中提交的改动要等下一次同步：离开书时阅读会话约 0.3–0.5 s 后才记下，刚好赶上一次同步就会留下一条
  待发送。WebDAV 同步只在按 "Sync now" 时进行（设置里写明 "Syncs only when you press Sync now"），用例像读者
  一样重复按 "Sync now"，直到没有待发送的改动。
- WebDAV 插件的设置（服务器地址、用户名、文件夹）和其他插件 KV 一样随书库漫游，连接时记下的端点却按设备核对。
  两台设备用不同地址连同一台服务器（例如一台走局域网地址、一台走域名），一台的地址会在下次拉取时覆盖另一台的，
  后者的同步报 "The sync plugin's server settings changed after connecting"，要求按另一台的地址重新连接；
  读者把地址改回自己能用的，这次改动又会漫游到另一台。夜间的 WebDAV 套件因此让两台设备经同一条 lane、
  同一个地址连服务器：WebDAV 只在按 Sync now 时同步，注入的故障只会落在正在同步的那台上。连接用的设置该不该
  漫游是插件存储的设计问题，套件没有改它。
- 大文件的回答发到一半时连接被重置（RST），WebKit 有时收不到这个错误：页面读得比数据到得慢时，重置会丢掉，
  `fetch` 的正文一直等下去，直到应用自己的 30 秒停滞时限把它当作网络失败（可重试）。故障代理的 `truncate`
  因此在发完保留的字节后按序关闭连接（FIN）。在隔离实例里试过：经代理用 RST 截断 8 MiB 的回答，`fetch` 停在
  已收到的约 4 MB 上不再动；按序关闭时几毫秒内报错；只发 64 KB 再 RST 也立即报错。

## 验证记录

2026-12-18，macOS（M5 Pro）。

框架本身（在最初 6 个文件、30 个用例的版本上测得）：

- 单次执行耗时中位数 0.3–0.6 ms。
- PNG 截图约 24 ms，JPEG 约 8 ms；旧 MCP bridge 截图约 870 ms。
- 隔离实例从启动到写出会话约 70 ms（首次冷启动约 2.4 s），到应用就绪约 1.4 s。
- 10 次运行期间每 0.3 s 记录一次前台进程，共 753 次采样，测试实例从未成为前台应用。
- 隔离实例的数据、缓存、日志和 WebKit 存储都留在 profile 内，真实的 `~/Library` 下没有出现 e2e 身份的目录。

桌面套件（13 个文件，75 个用例；当时其中 5 个是 todo）：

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

2026-12-19，合入 main 并修复上面"已知问题"之后的最终版本：

- 桌面套件 75 个用例，没有 todo，连续 3 次完整运行全部通过（75 pass、0 fail，用例约 45 s）。
- 运行时回归 182 个全部通过；`bun run ci` 通过。
- iOS、Android 手机套件各 1 次全部通过（6 pass），结束后两台测试设备都已关闭。
- 新改成断言的用例都先在没有修复的代码上确认失败：Escape 分层 2 个、Agent 2 个、同步 1 个、滚动模式后的
  Escape 1 个（2 次运行都失败）；书签用例修复前 8 次失败 1 次、修复后 25 次全部通过。
