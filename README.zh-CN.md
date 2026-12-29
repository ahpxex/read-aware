<div align="center">
  <img src="apps/landing/public/favicon.png" alt="ReadAware" width="72" height="72" />
  <h1>ReadAware</h1>
  <p><strong>读书，一个应用就够了。</strong></p>
  <p>
    现代的 Calibre，优雅的电子书阅读器，还有带记忆、可扩展的 AI 伴读。支持
    EPUB、MOBI、AZW3、FB2、PDF 等格式，完全离线可用，有没有 AI 都一样。
  </p>
  <p>
    <a href="https://readaware.app">官网</a> ·
    <a href="https://github.com/ahpxex/read-aware/releases/latest">下载</a> ·
    <a href="https://discord.gg/whDrKXwHWU">Discord</a> ·
    <a href="https://linux.do/t/topic/2575893">LINUX DO</a>
  </p>
  <p>
    <a href="README.md">English</a> · 简体中文 · <a href="README.ja.md">日本語</a>
  </p>
</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/landing/public/illustrations/zh/hero-dark.webp" />
  <img src="apps/landing/public/illustrations/zh/hero-light.webp" alt="电脑、iPad 和 Android 手机上的 ReadAware：中文经典的书架、竖排的《赤壁赋》和李白的《月下独酌》，周围是 1894 年版《傲慢与偏见》里 Hugh Thomson 画的人物" />
</picture>

> ReadAware 免费且完全开源。如果它让你的阅读更好，欢迎给项目
> [点一个 Star](https://github.com/ahpxex/read-aware)——这是新读者发现
> ReadAware 最重要的途径。

## 一个阅读器，一个 agent，开放的插件。

ReadAware 是一款免费开源的阅读器，支持 macOS、Windows、Linux、Android 和
iOS。它的中心是一个 agent——能调用工具、结合上下文回答问题，并从你在意的
书、段落、笔记和对话中构建一份持续生长的记忆。围绕它的是一套沙箱化的插件
系统，从内部扩展这个阅读器——也扩展这个 agent。

- **和句子待在一起。** 逐句阅读让页面保持安静、专注，对 ADHD 友好。
- **按你的方式做标记。** 划线、高亮、写笔记，都不打断阅读流。
- **就地提问。** 对着陌生段落直接和 AI 讨论、顺着一个想法追下去，或是查一个
  词，都不用离开书页。
- **从内部扩展它。** 从内置市场安装沙箱化插件：朗读音色、阅读主题、词典、
  读起来像书的订阅源、新命令——还有 agent 拿起来就能用的新工具。
- **把词留到以后。** 边读边给生词做批注，让它变成可复习的材料，而不是查完
  即忘的一次性检索。
- **把页面变成你的。** 语言、配色主题、字体、字号、行距等阅读设置都可切换。
- **看见习惯的形成。** 阅读时长统计让进度跨书籍、跨会话可见。
- **换台设备，接着读。** 通过 ReadAware 同步中继或自己的 WebDAV 服务器，
  端到端加密同步书籍、阅读进度、批注、对话和记忆。
- **几乎什么书都能读，也能把旧书库带过来。** EPUB、MOBI、AZW3、FB2、PDF、
  DOCX、ODT、RTF、Markdown、TXT、HTML 以及 CBZ、CBR、CB7、CBT 漫画共用同一套
  阅读、选择、批注和进度模型，无需格式转换；桌面端可直接从 `metadata.db`
  导入 Calibre 书库，也可从 Kindle、KOReader 和 Kobo 导入已有高亮与笔记。

<table>
  <tr>
    <td width="50%"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/landing/public/illustrations/zh/reader-dark.webp" />
  <img src="apps/landing/public/illustrations/zh/reader-light.webp" alt="逐句阅读王小波的《黄金时代》，伊丽莎白在一旁读信" />
</picture></td>
    <td width="50%"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/landing/public/illustrations/zh/memory-dark.webp" />
  <img src="apps/landing/public/illustrations/zh/memory-light.webp" alt="伴读说出贯穿整个书架的线索，两旁是交谈中的班纳特先生和伊丽莎白" />
</picture></td>
  </tr>
</table>

## 为什么感觉不一样

大多数应用把 AI 拧在侧边栏上。ReadAware 反过来：一个 agent 统筹检索、上下文
组装、工具调用和记忆，而界面是它可以操作的表面。插件从外部延伸同样的接缝——
沙箱化、权限受控，能加入音色、主题、词典、订阅源、命令，以及 agent 立刻就
会用的工具。

这个组合才是长线：agent 操作应用所走的契约，与插件的编写契约是同一套——
所以终有一天，它可以替你扩展这个应用。这个阅读器生来就是为了自我进化。

底下的工艺是地板，不是卖点。界面依旧安静、连贯、打磨到像素级——排版优先，
控件只在有用时出现，没有 AI 味——agent 也始终站在阅读体验旁边而不是接管它，
因为阅读器赢得注意力靠的是页面，不是壳。

## 平台

| 平台 | 状态 |
| --- | --- |
| macOS | 可用 |
| Android | 可用 |
| Windows | 可用；欢迎更多真实环境的测试 |
| Linux | 可用；欢迎更多真实环境的测试 |
| iOS | 已支持，可通过公开 [TestFlight 测试](https://testflight.apple.com/join/Za2HV7kF)安装；App Store 分发暂未上线 |

## 跨设备同步

跨设备同步现已可用。书籍、阅读进度、高亮、笔记、对话和记忆都可以在设备间
同步。支持漫游的应用、AI 和插件偏好也会同步；阅读排版等设备专属设置保留在
本机。你可以选择加密数据存放在哪里：

- **ReadAware 同步中继。** 在「设置 > 数据与同步」连接 ReadAware 账号，
  存储额度与方案见[定价页](https://readaware.app/zh/pricing/)。
- **自己的 WebDAV 服务器。** 从插件市场安装 **WebDAV Sync**，在插件设置中
  填写服务器地址、用户名、密码（或应用专用密码）和文件夹，再到「设置 >
  数据与同步」连接 WebDAV。数据存储在你的 WebDAV 服务上，而非 ReadAware
  中继，不需要 ReadAware 同步账号。

两种方式使用同一套同步引擎：数据在设备上加密后才上传，远端只存储密文。
连接同一账号或 WebDAV 文件夹的设备使用同一个加密口令。请妥善保管口令，
遗忘后无法找回。WebDAV 登录密码与数据加密口令是两回事。

ReadAware 依然本地优先：离线也能阅读和记笔记，重新联网后合并变更；断开同步
不会删除本地数据。可选的 AI 推理与同步加密是独立的：相关阅读上下文会发送给
你选择的模型服务商。

## 架构

ReadAware 用一个 agent 编排检索、上下文组装、工具调用和记忆更新。聊天记录
是原始素材而非记忆系统本身：持久上下文来自读者跨书籍的持续痕迹。

```text
ReadAware 应用
├── React 界面            书架、阅读器、批注、聊天、设置
├── 本地 agent 运行时     工具、检索、上下文、记忆更新
├── 插件运行时            沙箱 worker、市场、贡献点
├── SQLite                产品数据、事件日志、FTS、投影
└── 原生文件系统          导入的书籍与大块二进制

远程服务
├── 模型服务商            可选；通过读者自己的账号做推理
└── 同步存储              ReadAware 中继或 WebDAV；加密事件与 blob
```

Source of truth 在本地。原始领域事件构成可同步的记录；记忆和检索状态是可
重建的投影。检索用 SQLite FTS 加范围、时近性和重要性信号，不需要向量数据库。

插件和 agent 通过同一层领域 API 触达产品，每一次读、写和事件都带着来源——
用户、某个插件，或是 agent。今天 agent 能做的，明天插件就能扩展，反之亦然。

仓库本身是一个由 Turborepo 编排的 Bun workspace monorepo。

| 路径 | 职责 |
| --- | --- |
| `apps/web` | React 19 界面，TanStack Router、Jotai、Tailwind CSS v4 |
| `apps/desktop` | Tauri 2 外壳与原生存储 / 平台命令 |
| `apps/landing` | 官网与发布下载 |
| `packages/agent` | agent 运行时、模型适配、检索与记忆管线 |
| `packages/core` | 领域实体、事件与存储契约 |
| `packages/ui` | 共享设计系统与并置的 Storybook stories |
| `packages/plugin-types` | 公开的插件 API 面 |
| `plugins/` | 一方插件：词典、朗读音色、主题、RSS、逐句阅读、阅读目标、工作区配置、WebDAV 同步，以及批注 / 书库 / 记忆 / 文本 / 听读 / 维护各工作台 |

架构决策与目标数据契约见
[`docs/architecture/agent-architecture.md`](docs/architecture/agent-architecture.md) 和
[`docs/architecture/data-model.md`](docs/architecture/data-model.md)。插件 API 参考与发布指南见
[readaware.app/zh/docs/plugins](https://readaware.app/zh/docs/plugins)。

完整导航见 [文档目录](docs/README.md)，包括当前契约、验收证据和历史档案。

## 发布

版本 tag 会通过 `.github/workflows/release.yml` 构建 macOS、Windows、Linux、
Android 和 iOS（未签名，供自签安装）产物。最新下载与安装文件见
[latest release](https://github.com/ahpxex/read-aware/releases/latest)。

## 赞助商

ReadAware 免费且开源。真诚感谢支持它一直走下去的赞助商们：

- [ikeba株式会社](https://www.ikeba.jp/)——一家来自东京的科技公司，
  深耕 AI 与医疗两个方向。

有意赞助 ReadAware？欢迎在
[ReadAware Discord](https://discord.gg/whDrKXwHWU) 联系我们。

## 社区

- [ReadAware Discord](https://discord.gg/whDrKXwHWU)——提问、反馈 bug、聊想法、
  分享阅读故事都欢迎。
- [LINUX DO 发布帖](https://linux.do/t/topic/2575893)——中文讨论也可以在这里
  继续。

想参与开发，请先读 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 许可证

ReadAware 基于 [GNU AGPL-3.0](LICENSE) 免费开源。

公开的插件 API [`@read-aware/plugin-types`](packages/plugin-types/LICENSE)
采用 MIT 许可，因此第三方插件可以自由选择任何许可证。
