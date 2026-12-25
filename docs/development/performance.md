# 性能测试

`apps/desktop/e2e/perf` 用很重的书、几千本的书库和两年的阅读记录驱动真实的桌面应用，给每个操作的耗时、停顿、
掉帧、内存和 CPU 定了上限，超过就失败。它建立在 Understudy 的性能接口上（`app.measure`、`app.memory`、
`app.cpu`、`app.startup`、`toHoldMemory`、`metric`、`app.logs`），接口本身见它的
[README](https://github.com/ahpxex/understudy#measure-performance)。

## 运行

| 要做什么 | 命令（仓库根目录） |
| --- | --- |
| 跑全部性能用例 | `bun run test:e2e:perf` |
| 只跑一个文件 | `bun run test:e2e:perf memory` |
| 保存这次的数字 | `bun run test:e2e:perf --metrics=/tmp/after.json` |
| 和之前的一次比较 | `bun run test:e2e:perf --baseline=/tmp/before.json`：某个数字变差超过 25% 又超过它自己的波动时失败，`--tolerance` 改这个比例 |

改动之前存一份 `--metrics`，改完用 `--baseline` 比较。只看有没有超过上限不够：上限大约是近两年的 Mac 实际需要的
两倍，用来发现随书或书库变大而变多的工作，变慢 30% 不会碰到它。

- 应用按 cargo profile `test-runtime` 构建（`READAWARE_E2E_OPTIMIZED=1`，配置文件会设好），优化程度和发布版相同。
  普通端到端测试用的未优化构建慢得多，量出来的数字没有意义。
- 一次只跑一个文件，机器上不要同时做别的事。负载高于核心数时开头会提示：这时时间类的数字偏大，内存类的仍然可信。
- `READAWARE_PERF_SLACK=3` 把时间、停顿、掉帧和 CPU 的上限放宽三倍，给慢的机器用；内存上限不变。
- 书和书库第一次用到时生成，放在 `target/e2e-perf`（被 git 忽略），之后每次复制一份来用。书库跟着写它的
  `ra` 走，存储代码改变后会重新生成。要全部重来就删掉这个目录。

`.github/workflows/perf-nightly.yml` 每晚在 macOS runner 上跑一遍，上限放宽三倍，数字作为 artifact `perf-metrics`
保存 90 天。runner 之间快慢不同，所以那里不和前一晚比较；要看趋势，下载两份来比。

## 覆盖

| 文件 | 场景 |
| --- | --- |
| `startup.e2e.ts` | 一本书和 5,000 本书的书库各启动三次；静置时的 CPU 和内存 |
| `shelf.e2e.ts` | 5,000 本书、5,000 条标注、两年阅读记录：书架滚动、排序、分组、换布局、搜索框逐字输入、笔记页打开、滚动和搜索、统计页 |
| `reading.e2e.ts` | 七本重的书（4.5 MB 长篇、单章 120 万字、整页插图、扫描 PDF、400 页文字 PDF、漫画、8 MB 纯文本）：打开、连续翻页、跳到结尾和开头、离开、再打开，以及翻页后的内存；长书上的目录、搜索、字号、滚动模式、改变窗口大小 |
| `memory.e2e.ts` | 同一本书反复打开和关闭，每一轮留下多少内存；从头翻完一份扫描件时的内存峰值 |
| `chat-import.e2e.ts` | 书内对话逐字收到长回答，同时输入；一次导入 300 本书，期间滚动书架；导入大文件；导入之后的 CPU |

每个文件最后都检查应用日志：期间出现任何错误，用例失败。

## 加一个用例

- 一个操作：`within("名字", await app.measure(操作, { until: 结果的 locator }), { time, pause, late })`。
  `time` 是到结果出现在屏幕上为止，`pause` 是页面最长一次没有反应的时间，`late` 是晚到的帧所占的比例。
  `until` 在操作之前不能已经成立。
- 内存：`holds("名字", await app.memory(), 上限 MB)`。怀疑泄漏时用 `toHoldMemory` 重复同一个步骤，看每一轮多出多少，
  不要只比较前后两次：WebKit 闲下来几秒后才归还一部分内存。
- 名字写进报告后不要再改，否则和以前的报告对不上。
- 上限取安静的机器上几次运行的中位数的两倍左右。用例因为上限失败时，先在安静的机器上重跑，再找原因；不要为了通过
  而放宽上限。

## 找原因

`app.measure` 说明哪个操作慢、停顿在第几毫秒、期间发了哪些原生命令、每个进程用了多少 CPU，不说明是哪段代码。接着：

- 页面的停顿：`bun run dev` 里用 Web Inspector 的 Timelines，或者 `sample <WebContent 的 pid>`。
- 内存：`footprint <pid>` 和 `vmmap -summary <pid>` 把占用分成 JS 堆、图层（`IOSurface`、`CoreAnimation`）和
  图片。图层随每次操作变多而 JS 堆不变，问题在页面的 CSS 或画布，不在 JS 对象的引用。
- 在命令行里看正在运行的应用：`bun run understudy memory`、`bun run understudy measure 10`、
  `bun run understudy logs --follow`。

## 量出来并已修复的问题

2026-12-25，M5 Pro，优化构建。

| 问题 | 原因 | 修复前 | 修复后 |
| --- | --- | --- | --- |
| 读扫描 PDF 时内存很高（[#72](https://github.com/ahpxex/read-aware/issues/72)） | 每页的 2D 画布在 WebKit 里各占几份图层，读过的页留得太多 | 翻页中 1.2–1.5 GB，回到书架后 716 MB | 0.75–0.88 GB，约 440 MB |
| 滚动模式下每开关一次书，内存就多一截，直到退出应用 | 滚动容器外层的元素在 `position: fixed` 和其他值之间切换时，WebKit 不释放容器的图层 | 每次 30–48 MB | 0–2.4 MB |
| 打开单章 120 万字的书很慢 | 章节放进页面后才量阅读区的大小，WebKit 因此先把整章排一遍，「先排读者所在的一段」没有起作用 | 961–1795 ms | 413–553 ms |
| 5,000 条标注的笔记页很慢 | 全部标注一次渲染，5.7 万个节点 | 打开 1012 ms | 约 170 ms，2,200 个节点 |
| 启动后不久界面卡一下 | 系统选书面板在书架还在显示时预热 | 一次长停顿 | 等书架安静、没有操作时再预热 |
| 为一本书建全文索引时原生命令太多 | 每写一段文字，写之前和写之后各核对一次原文件 | 每段核对两次 | 每段一次，最后发布时再核对一次 |

用例途中还发现一个不是性能的问题：关上一本书后、它的阅读记录还在保存时就打开另一本，会弹出「出错了」的提示，
其实什么都没坏。现在只有真的没存下来才提示。

## 没有覆盖的部分

- 发布的安装包：它不带 Understudy。优化程度相同，但代码签名、CSP 和安装后第一次启动的开销要在安装包里看。
- 手机：Understudy 在手机上读不到进程的内存和 CPU。
- Windows 和 Linux：接口都支持，用例还没有在那里定过上限。
- 合成器自己完成的滚动和动画：量到的帧是页面线程的帧，合成器单独掉的帧看不到。
