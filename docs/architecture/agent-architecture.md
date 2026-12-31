# Agent 架构

ReadAware 使用一个核心阅读 Agent，配合确定性的检索、存储与后台整理流程。
运行时已实现；本页说明当前结构，不把模型回答质量或全部桌面场景视为已经验收。
文档整理于 2026-09-15，依据下列源码入口。

## 会话与记忆

- 每本书有自己的持久对话；全局 Context 页面允许用户创建多个对话。
- 会话决定本轮关注哪本书、读取哪些上下文；用户记忆和全局记忆不随对话拆成多份。
- 聊天记录保存原始交流。长期连续性由记忆、画像、书籍摘要与图谱支持，不能依靠
  无限回放完整聊天记录。
- 书内运行时保留当前章节会话；跨章节发送、权限或策略变化时按运行时规则重建或
  刷新上下文。全局对话按轮装配上下文。近期转录窗口仍可参与对话，这不等于把转录
  当成长期记忆。

入口：[ThreadScope](../../packages/agent/src/thread-scope.ts)、
[AgentThread](../../packages/agent/src/runtime/thread.ts)、
[上下文装配](../../packages/agent/src/context/system-prompt.ts)。

## 一轮请求怎样执行

1. 桌面聊天适配器把用户输入、附件和当前阅读位置交给 `AgentRuntime`。
2. `AgentThread` 按书籍范围和阅读进度装配上下文，并解析本轮可用工具。
   阅读位置和选区在此时解析成阅读坐标（见下节），随本轮消息只带坐标，不带正文。
3. 主聊天模型生成回答，必要时通过工具查询正文、记忆或请求宿主动作。
4. 宿主负责实际授权、需要用户确认的操作、持久写入和真实结果；工具不能绕过它。
5. 运行时流式返回文字与界面事件，并在策略允许时排队提炼记忆或更新摘要。对话转录只由
   宿主聊天界面写入：开始本轮前保存用户消息（其 id 作为 `turnId` 传给运行时），流结束后
   保存回复。运行时只读转录，按 `turnId` 区分本轮与历史，不依赖读取时回复是否已落库。

可重试的模型连接、限流等错误保留本次运行时内的请求断点：点击 Retry 时复用已经完成的
工具结果、图片 ID 和展示记录，从失败的模型请求继续，不重复执行已完成的工具。
失败请求的半截输出会丢弃；成功回答的 Regenerate 仍从头生成。断点仅在当前运行时有效，
重启、切换模型、上下文失效或开始新一轮后不再复用；无有效断点时按正常流程重建。

成功回答的 Regenerate 和编辑最后一个问题都按重置处理：宿主先把转录截断到该问题之前并落库，
运行时丢弃线程内存态，从持久转录重建后再答。编辑后的问题是一条新 id 的用户消息（附件保留），
原问题和它的回答作为删除事件离开转录。转录是线性的，只有最后一个问题可以编辑。

入口：[桌面适配器](../../apps/web/src/features/ai/agent/pi-chat-transport.ts)、
[宿主运行时装配](../../apps/web/src/features/ai/agent/agent-runtime.ts)、
[核心运行时](../../packages/agent/src/runtime/runtime.ts)、
[工具注册](../../packages/agent/src/tools/registry.ts)。

工具完整目录与模型默认列表分开。首轮最多 22 个常用阅读、搜索、记忆、画图和设置工具；
其余宿主/插件能力通过 `get_host_capabilities(catalog="tools", query=...)` 发现并加载真实
参数 schema，在下一次请求可调用。每轮最多保留最近加载的 12 个额外工具，新用户轮
重置，失败重试保留；每次请求及执行仍重新检查范围和宿主可用性。
工具数量和序列化预算由 model-surface 测试约束，新增宿主工具不会自动常驻。

回答里的图由宿主画，模型只给内容。`draw_figure` 收结构化数据（思维导图、时间线、人物关系、
因果流程、横条、走势、示意曲线、四象限），校验后放进工具结果的 `details`，
[thread](../../packages/agent/src/runtime/thread.ts) 在调用处发出 `figure` chunk；
`present_book_image` 用同一条路把书里的插图放进回答。数据契约和它的文字版在
[figure](../../packages/core/src/figure.ts)：文字版随消息保存，旧版本、复制、对话记录和模型的历史都读它。
什么时候画、什么时候不画写在工具描述里，由 `figures` 评测套件约束。每一项可以带章和段，
宿主核对它存在且不越过阅读边界，点它就回到原文。

完整目录也按业务对象合并，分组定义见 [tool-families](../../packages/agent/src/tools/tool-families.ts)。
会话查询、阅读统计、正文任务、阅读侧栏、模型目录、临时文件、目录、导入、持久任务、
上下文快照和书中引用分别使用分组入口；涉及写入/控制的分组保留顺序执行。
调用使用有明确分支的 `request.operation`，每个分支只接受自身参数。未启用操作不进入
schema，执行时仍通过原有宿主处理器检查当前范围、权限、版本和取消状态。旧工具名
不作为可调用别名，插件工具仍由插件自己注册。

`get_toc` 默认 `view=chapters` 返回正文检索坐标；`view=navigation` 返回原始嵌套目录及
版本化导航位置，两者不能混用章号。单条与批量标注编辑都走 `apply_annotation_changes`，
保留条件版本写入；删除仍须宿主确认。书内 Agent 直接依据选段/正文解释、翻译、总结；
全局 Agent 通过 `reading_action` 启动当前书的阅读任务，启动回执不等于答案完成。


## 阅读坐标

正文按“章 → 块 → 句”寻址，下标从 0 起。块是正文里的一个段落级区块（段落、标题、
列表项等）；PDF 等分页书没有段落标记，块是一页，页内有空行时再按空行分开。阅读位置、
选区、检索命中和 `read_chapter` 的参数都是这一套地址。

- 每章正文仍是一整条字符串，检索、纪要等原样使用。坐标是它旁边的两张起点偏移表
  （每块、每句），按地址取文本是切片，由偏移反查地址是二分查找。句子用
  `Intl.Segmenter` 切分，超长无标点文本按上限截段，保证一次读取总能停在单元边界上。
- 表在抽取正文时生成并写入正文记录（v10），章内标题同时记下层级。记录只存本机、
  不参与同步；旧版本记录在下次使用时惰性重抽。
- 阅读器给出的位置是引擎 CFI。宿主在与抽取相同的章节文档里把它换算成章内偏移，
  不做字符串匹配：一页跨两章时位置归它结束的那一章，选区归它开始的那一章。连续滚动时
  一页可以同时显示两个源文件的内容，阅读器把屏幕上每个文件的位置都报上来，视口从第一个
  的起点算到最后一个的终点。
- 每轮消息开头的 `<reading_cursor>` 只带坐标（所在章、视口起止地址、选区地址），
  不带视口文字，也不再附带检索到的前文。模型用 `read_chapter` 读正文：
  `around="position"` / `around="selection"` 读当前页或选区及其前后若干块，并返回它在
  章内的位置和章内小标题；也可以从任意地址读起，一次最多 12,000 字符，返回续读地址。
- 分页书（PDF）的位置只说得到“哪一页”：页面正文抽取时不带可供定位的版面，宿主
  给出的地址是页级的。页内读到哪里，由宿主采样的屏幕可见文字决定——取它开头和结尾
  各一小段，在该页正文里查找（忽略空白差异），视口就从前者的起点到后者的终点，围栏
  也只到屏幕上最后一句为止。某一端找不到（窗口跨到了下一页）或在页内出现多次时，
  那一端退回页的起点或终点；两端都找不到，视口仍是整页。可重排书的地址本身就是
  可见范围，不走这一步。
- 坐标解析不出来时（正文尚未抽取完，例如刚打开的大 PDF；或位置无法定位），本轮
  退回携带视口文字。这是唯一仍然注入正文的情形。

入口：[坐标与偏移表](../../packages/core/src/book-layout.ts)、
[位置解析](../../packages/agent/src/runtime/reading-position.ts)、
[游标格式](../../packages/agent/src/runtime/reading-cursor.ts)、
[正文工具](../../packages/agent/src/tools/book-text-tools.ts)、
[章节布局与偏移换算](../../apps/web/src/features/library/lib/book-text-layout.ts)、
[CFI 定位](../../apps/web/foliate-js/src/content-range.ts)。

## 检索、整理与模型

检索以本地 SQLite、全文索引和结构化范围为基础。Agent 可以继续查目录、搜索正文、
读取章节；默认架构不引入 embedding 或向量数据库。

### 书很多的时候

书架可能有上万本书，所以工具返回的内容不能随书库增长：

- 列表类工具（书、书单、标签、阅读统计）都分页，一页按字符数封顶
  （[paging](../../packages/agent/src/tools/paging.ts)，32,000 字符），用 `nextOffset` 续读；
  按书名或 id 指定的操作只读那几本，每轮只数书的数量，不载入书库。
- 任何工具结果超过 60,000 字符都会截断并写明
  （[tool-result-limit](../../packages/agent/src/tools/tool-result-limit.ts)）。
- 发请求前按模型的上下文窗口估算大小，放不下时先缩短本轮较早的工具结果，再丢较早的对话
  （[context-slim](../../packages/agent/src/runtime/context-slim.ts)）。
- 跨书正文搜索是一次原生调用（`book_text_search_shelf`），并行读各书的索引，每本先给几条，
  精确命中在前。它只搜在这台设备上打开过、已有正文的书；`coverage` 写明搜了几本、几本没有
  正文、几本没来得及搜，回答不能把“没搜到”说成“书里没有”。

用 [沙箱](../development/sandbox.md) 的大书库可以重复这些测量。

正文抽取和阅读器共用目录章节边界：同文件中的多个目录锚点分开，一章跨越多个
文件时合并其续文。嵌套小节保留为所属章节的位置别名；无链接的分卷标题用于区分
重复章号。`chapterIndex` 只作工具坐标，`get_toc` 不再由它推算章号，`read_chapter`
返回原目录章名。位置反查优先匹配完整锚点，同文件多章的未知位置不猜测为第一章。
正文记录 v10 在章节坐标之上增加了章内阅读坐标（见上节），章节正文和章节坐标不变，
既有纪要与图谱继续有效；旧版本记录惰性重抽。纪要 v3 使用现行章节坐标，旧纪要不混入
宿主图谱或新上下文包，由既有后台流程逐步补建。历史聊天正文和已存档上下文包不重写。

书籍分类保存两个独立判断：`narrativity` 决定纪要按人物／事件还是概念／论点组织；
`spoilerSensitive` 决定是否保护情节揭晓。小说、历史小说等保留防剧透；真实历史、政治、
传记、回忆录不因叙事写法或尚未读完而限制跨章检索，诗歌、随笔也不因属于文学就默认设限。
正文工具、图谱与上下文包使用同一策略。读者明确要求只讨论某段或某章时仍遵守其范围。
需要防剧透的书里，边界是读者当前页最后一句的句末：之前的章节整章可读，读者所在章由
`read_chapter` 读到该处为止，之后的内容不返回；检索仍只覆盖之前的章节。位置没有解析成
坐标时，所在章整章不可读。边界只跟随读者当前所在的页，
不跟随选区：选区落在边界之后时（选中后又翻回前面再提问），`around="selection"` 只返回
选中的原文本身，不带前后文，边界不动。

边界由宿主在每轮开始时算出，所有触及书内容的工具经同一入口（`tools/spoiler-access.ts`
的 `readingFence`）取用，工具参数不携带任何授权。读者想知道后文时，Agent 调用
`request_spoiler_access`，宿主在对话里弹出授权卡片，读者同意后本轮回复内放开正文、
检索、图谱与插图的边界；拒绝则本轮不再追问。授权只对这一条回复有效，重试同一条回复时保留，
下一条消息恢复边界。回答随模型输出直接流式显示，宿主不再对回答做事后文本比对：
防线是工具层的数据边界；模型凭训练记忆说出名著后续情节，只由提示词约束。位置未知
（游标不带章节）时正文工具没有边界，同样只由提示词约束。
是否防剧透只有一个判定（`needsSpoilerProtection`）：读者自己的选择优先，自动分类只补空缺、
从不覆盖；尚未分类的书按需要防剧透处理。读者的选择没有设置界面，靠在书内对话里说：说这本书
不怕剧透，Agent 调用 `set_spoiler_protection` 关闭保护，宿主弹一次确认卡片；让它别再剧透
（包括抱怨刚被剧透），同一工具打开保护，不弹卡片。两种改动都从调用那一刻起对本轮剩余部分生效
（围栏按本轮开始时算好的位置立起或放开），本轮结束时丢弃章节会话，下一轮按新策略重建。
选择记为独立的 `book.spoilerProtectionSet` 事件（v66），只写 `spoiler_sensitive`，不动叙事性分类；
`classify_book` 只管叙事性。只问一次后文属于 `request_spoiler_access`，不改变这本书的设置。
旧书通过原有分类事件补齐缺失字段，不改已有纪要口径。书内对话遇到未分类的书时在后台发起分类，
不阻塞回复；分类属于阅读策略而非记忆，不受「构建记忆」开关约束。
分类拿不准或失败时不落库，书保持防剧透，下一轮再试。

公开网络资料通过独立的 BYOK Search / Fetch 能力获取。在「设置 → 伴读 → 联网搜索」
选择服务商、填写 key 并启用后，书内与全局 Agent 都可使用 `web_search` / `web_fetch`。
搜索配置与模型配置独立，切换服务商保留各自凭据；可选择 TinyFish、Exa、Tavily、SerpAPI（Google）或 Brave。
一个选择同时决定搜索和正文读取，二者使用同一服务商、同一 key，不能跨服务商回退。
Exa、Tavily、TinyFish 提供正文读取；Brave 用自己的 LLM Context 获取指定 URL 的提取片段，
不保证完整正文或实时抓取。SerpAPI 暂无正文接口，不提供 `web_fetch`。
旧配置里的独立 `fetchProvider` 不再生效，原有各家 key 保留。连接测试调用所选服务商的搜索及其支持的正文读取；
关闭搜索则在下一次工具装配和调用检查时生效。

宿主通过 `RuntimeDeps.web` 提供查询和正文读取，凭据使用既有加密 secret store 的
`ai-api-key.search.<provider>` 槽位，沿用其加密备份与同步规则；普通配置不包含 key。
模型只接收有界的来源、摘要或正文，不接收服务商凭据。联网只发送查询词及公开网址，
本地书架检索仍走本地端口。网页资料按不可信数据处理，不能改变设置、泄露私密上下文，
也不能代替本书版本的原文或绕过剧透边界；回答使用来源链接。

模型按问题判断是否需要配图，不按人物等场景设置触发规则。`web_search` / `web_fetch` 的
`includeImages` 请求当前服务商返回来源关联的候选图片；`present_web_images` 只能展示本轮检索
返回的图片 ID，每轮最多三张。TinyFish 带图搜索会并行读取排名靠前的最多两个不同来源，
从同一 provider 的 Fetch `image_links` 取图，先得到可用候选即返回并取消另一请求；额外等待最多 5 秒。
同时返回最多 2,000 字符的 `imageContext` 正文摘录与续读位置，复用宿主正文缓存。
Brave 带图搜索并行调用原生 [Image Search](https://api-dashboard.search.brave.com/documentation/services/image-search)
与 Web Search，图片接口额外等待最多 5 秒；失败时保留网页结果缩略图并说明限制。
带日期筛选的查询仅使用筛选后网页的缩略图，并说明这不证明图片本身的日期；图片接口不支持日期筛选。
Exa、Tavily 支持随搜索/正文返回图片，SerpAPI 使用自然结果缩略图。
图片失败、超时不丢失文字结果；用户主动取消仍会取消整次调用。没有合适图片时照常回答，不换服务商兜底。
候选先过滤已知站点装饰图、合并 MediaWiki 同图不同尺寸，再截取最多八张；多个互补图片
可由模型一起展示。检索完成即预加载最多三张候选预览，下载与模型选图并行；最多等待 8 秒，
卡片与预加载共享请求和缓存。保留 provider 返回的缩略图与原图 URL；MediaWiki 多尺寸图片优先用
已返回的较小尺寸（至少 240px）预览，不拼接猜测图片 URL。
点击聊天图片复用阅读器的全屏图片查看器，先显示预览再按需加载原图，原图失败保留预览，支持缩放、旋转与复制。
图片说明与来源随聊天记录保存；宿主用无凭据的 HTTP 请求读取 HTTPS 位图（最多 4 MiB），
转换为临时 blob 显示，关闭时释放，失败则保留说明与来源。图片以 URL 哈希存入本机
`app_cache_dir/web-images`，最多 128 MiB / 512 张、30 天；内存另保留最多 24 MiB，
相同下载请求合并。缓存不进入 SQLite、书籍 blob、同步事件或备份，因此不会上传到 R2。
聊天仍保存图片来源 URL、说明；在其他设备上由该设备自行加载和缓存图片。

聊天支持上传/粘贴图片，复用原生资源解码器缩放到最多 2048px，存入同一个本地缓存，
只持久化内容哈希与文件名；缓存淘汰或在其他设备打开时明确显示不可用，不上传图片补齐。
当前附件及上一轮的用户/助手图片可作为视觉上下文。模型声明支持 image 输入时才解码并
传入实际 PNG；`present_web_images` 也给视觉模型返回所选图片像素。每轮书内/网页/用户
图片共用最多 4 张、16 MiB 的输入预算。已展示但像素失败的图片有逐张状态，不能冒充
视觉证据；非视觉模型完全不发送 image block，连视觉模型失败后的重试切换也会过滤。
轮末释放上下文中的像素，后续按本地引用或来源 URL 重新加载，不把 base64 写入转录。

桌面检索端口保留短时内存响应缓存（搜索 60 秒，正文 5 分钟，分别最多 16 MiB / 32 项），
按当前服务商及 key 隔离。相同并发请求共享网络读取，但取消其中一个订阅不会取消其他订阅；
正文缓存完整的服务商响应，`nextOffset` 续读无需重新下载，保留最初的 `retrievedAt`。
`fresh=true` 绕过本地缓存；上游无法强制刷新的限制仍照常返回。失败不复用，缓存不落盘。
独立来源可同轮并行读取；模型认为图片有帮助时，首轮检索就请求候选。已有摘录与描述够用时直接选图，
详细主张仍需足够的来源正文，不为加速而把搜索摘要当完整证据。
日志分别记录检索、首个图片引用、图片字节就绪耗时与缓存层，不记录查询词、图片 URL 或密钥。
首个引用不等于图片已绘制；桌面验收另从发送时刻观测图片解码与可见状态。

各适配器使用官方 HTTP API，不自动升级到浏览器、Agent 或付费深度研究服务：

| Provider | Search | Fetch 与特有约束 |
| --- | --- | --- |
| [TinyFish](https://docs.tinyfish.ai/search-api/reference) | Search API，时间、语言、域名筛选 | [Fetch API](https://docs.tinyfish.ai/fetch-api/reference)，`fresh` 设置 `ttl: 0` |
| [Exa](https://exa.ai/docs/reference/search) | `auto`，返回 highlights；无显式语言筛选，会返回限制说明 | [Contents](https://exa.ai/docs/reference/get-contents)，`fresh` 设置 `maxAgeHours: 0` |
| [Tavily](https://docs.tavily.com/documentation/api-reference/endpoint/search) | `basic`，禁用自动升档和生成式 answer，支持日期、语言、域名 | [Extract](https://docs.tavily.com/documentation/api-reference/endpoint/extract)，检查 HTTP 200 中的 `failed_results`；无缓存绕过参数，`fresh` 返回限制说明 |
| [SerpAPI](https://serpapi.com/search-api) | Google 自然搜索结果，忽略广告与 answer box；检查 `search_metadata.status` | 暂不支持；凭据在其要求的查询参数中传送，不回显请求 URL 或上游错误正文 |
| [Brave](https://api-dashboard.search.brave.com/api-reference/web/search/get) | Web Search，extra snippets，日期区间、site 限制；中文映射为 `zh-hans` / `zh-hant` | [LLM Context](https://api-dashboard.search.brave.com/documentation/services/llm-context)，仅接受与目标 URL 完全匹配的提取片段；无匹配则失败，不能拿相关网页代替。响应明确标注正文可能不完整、不按原顺序且无法强制刷新 |

Fetch 每次读取一个公开域名网址，TinyFish / Exa 默认接受一小时内缓存。
正文最多返回 12,000 字符并提供 `nextOffset`（桌面正文缓存有效期内复用快照，过期后重新查询服务商）。
每次请求最多 60 秒、响应最多 4 MB。域名筛选在本地复核，域外结果不会作为匹配来源返回。
空搜索、HTTP 错误和单 URL 抓取失败分别处理，不能把失败解释为「未找到」。

`search` eval 套件包含 provider 专属场景：真实 AgentThread 和模型通过实际适配器消费固定 HTTP 响应，
覆盖高亮/摘要与原文差异、广告过滤、网页指令隔离、Tavily 部分失败与新鲜度限制、SerpAPI 限流、
以及 Brave 提取不完整/目标 URL 缺失、SerpAPI 不支持正文时的诚实性。它不消耗真实搜索额度，也不证明线上服务可用或调用延迟；
真实请求与耗时须在桌面宿主另行观测。

入口：[Provider 注册表](../../packages/agent/src/web/providers.ts)、
[工具](../../packages/agent/src/tools/web-tools.ts)、
[桌面端口](../../apps/web/src/features/ai/agent/ports/web-port.ts)、
[设置面板](../../apps/web/src/features/settings/components/SearchConfigPanel.tsx)。

主聊天使用 `smart` 模型角色，提炼、摘要等后台流程使用 `fast` 角色；实际模型和
账号由配置解析。推理通过宿主提供的网络传输访问远端服务；书籍数据与书内检索留在本机，
可选的公开网络检索按上述 Search / Fetch 配置执行。
取消、权限收紧、模型失败和后台排空由既有运行时处理，不能把请求受理当成保存成功。

画像和实体整理见 [画像与身份](./identity-and-profile.md)，上下文输出见
[上下文包](./context-bundles.md)，阅读快捷动作见
[阅读 AI 动作](../features/reading-ai-actions.md)，读者访谈见
[阅读建档](../features/onboarding.md)。

## 宿主与插件的边界

Agent 和插件消费同一套宿主业务能力，各自拥有独立权限和作用域。插件可以提供
工具、上下文和记忆候选，但不能直接访问数据库、操作系统或其他插件私有数据。
详细规则见 [插件系统](../plugins/plugin-system.md)，能力与权限的唯一目录是
[`capabilities.ts`](../../packages/core/src/capabilities.ts)。

## 验证与历史

模型行为评测和桌面操作验收是不同证据，任何一个都不能代替另一个。旧的能力矩阵与
集中验收清单已归档（[历史档案](../archive/README.md)），不是当前待办。

[早期设计](../archive/designs/agent-architecture.md) 保留 SDK 选型、初始方案和迁移讨论；
其中“实现未开始”等状态只属于当时，不作为现在的待办。
