# ReadAware 文档

这里记录当前架构、功能契约和开发规范。按要解决的问题进入，旧设计和
旧审计集中放在 [archive](./archive/README.md)，不作为当前状态或自动待办。

## 从哪里开始

| 想了解什么 | 入口 |
| --- | --- |
| AI 阅读助手怎么工作 | [Agent 架构](./architecture/agent-architecture.md) |
| 数据怎么保存、重建和同步 | [本地数据](./architecture/data-model.md) · [同步引擎](./architecture/sync-engine.md) |
| 插件能做什么、如何接入 | [插件简明说明](./plugins/plugin-system.html) · [插件指南](./plugins/plugin-system.md) |
| 宿主、Agent、插件各有哪些能力 | [能力目录](../packages/core/src/capabilities.ts)（唯一来源），插件接口见 [公开契约](../packages/plugin-types/src/index.ts) |

## 架构与数据

- [Agent 架构](./architecture/agent-architecture.md)：会话、上下文、模型、工具和后台记忆流程。
- [本地数据](./architecture/data-model.md)：事件、投影、本机状态、文件和数据库事实源。
- [同步引擎](./architecture/sync-engine.md)：加密传输、合并、文件、检查点和新设备引导。
- [画像与实体身份](./architecture/identity-and-profile.md)：画像投影、人物别名与合并、自动整理。
- [上下文包](./architecture/context-bundles.md)：有来源版本和授权边界的阅读上下文归档。
- [命令行 ReadAware](./architecture/cli.md) / [网页版](./architecture/cli.html)：无 Agent 的 `ra`，独立直连同一书库，与 app 共用存储与导入实现；其他 AI 应用通过它和 [ReadAware Skill](../skills/readaware/SKILL.md) 读取阅读数据。

## 功能契约

- [阅读建档](./features/onboarding.md)：访谈、候选确认、画像与记忆共同保存。
- [阅读 AI 动作](./features/reading-ai-actions.md)：解释、查词、翻译和章节总结。
- [书籍元数据、标签与评分](./features/book-metadata.md)：按来源解析的描述字段、插件扩展字段、标签和评分。
- [从其他阅读应用导入标注](./features/annotation-import.md)：Kindle、KOReader、Kobo 的划线与笔记如何读取、对应到书、定位到正文并去重。
- [导出笔记](./features/annotation-export.md)：划线、笔记和提问写成 Markdown 文件的范围、排列与写法。
- [书籍文件的存放位置](./features/book-storage.md)：把书籍原文件放到别的文件夹或磁盘。
- [完整备份](./features/full-backup.md)：数据覆盖、选择、合并及失败恢复。
- [桌面系统集成](./features/desktop-integration.md)：开机启动、文件关联和系统文件接收。
- [App Store 版](./features/app-store.md)：iPhone 和 iPad 上的套餐购买、登录、AI 授权，以及上线前的配置。
- [提醒、闹钟与系统通知](./features/reminders.md)：谁能设置提醒、同步后各设备如何响铃、移动端系统闹钟与桌面后台常驻。

## 插件

- [插件系统](./plugins/plugin-system.md) / [网页简版](./plugins/plugin-system.html)：插件是什么、能做什么、被什么约束；每个函数的细节在公开契约的注释里。
- [延迟任务](./plugins/plugin-deferred-tasks.md)：周期及一次性任务的排队、取消和中断语义。
- [资源限制](./plugins/resource-limits.md)：Worker 通信、存活资源、网络流量和安全重试。

## 开发规范

- [项目开发约定](../AGENTS.md)：架构边界、UI、错误处理及交付规则统一维护在根目录。
- [多语言](./development/i18n.md)：文案、翻译、语言切换及格式化。
- [诊断与日志](./development/diagnostics.md)：本地日志、导出诊断包和主动报告。
- [测试分层](./development/testing.md)：单元、组件、Story、集成、阅读器运行时和端到端各测什么，怎样写组件测试和只替换原生端的集成测试，怎样对读书文件的原生代码做模糊测试，以及同步和书中对话的形式化模型。
- [端到端测试与应用驱动](./development/e2e-testing.md)：用 Understudy 写桌面端到端测试，或从命令行驱动正在运行的应用。
- [性能测试](./development/performance.md)：给启动、书架、开书、翻页、对话、导入的耗时、停顿和内存定上限，怎样比较两次运行、找原因。
- [沙箱](./development/sandbox.md)：多开互不干扰的实例，操控它们的 relay、网络和模型，生成大书库做压力测试。

## 示例与历史

- [卡拉马佐夫兄弟叙事图](./examples/karamazov-graph.html)：按阅读进度查看人物关系的交互示例。
- [历史档案](./archive/README.md)：旧设计、旧审计、旧验收计划及恢复原文的方法。

## 怎样维护

1. 当前契约按主题更新，不按日期另起状态说明；验证结果写回对应文档，注明日期和环境，不堆积原始运行工件。
2. 先更新已有文档。一个主题只有一个主要说明，其他地方用链接引用。
3. 数据库 schema 以运行时迁移为准；设计、源码接通、模型评测和真实运行证据分别标明。
4. 已被替代的设计或审计移到 archive 并登记替代入口；已合并文件删除，不留平行正文。
5. 移动文档时同时修正站内链接、代码中的文档引用和生成器路径。

普通文档整理只运行受影响的链接检查（`bun run check:docs`）。
