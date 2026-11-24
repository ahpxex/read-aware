# 书籍元数据、标签与评分

书的描述信息分来源保存，显示时按来源优先级解析；标签和评分是用户（或代用户行事的
Agent）对书的整理。三者都走事件，随同步与备份保持一致。插件可以提供标准字段的补充值，
也可以声明自己命名空间下的新字段（如 `douban.rating`）。

## 字段

标准字段键不带命名空间，键名一经发布不可改：

| 键 | 值 | 说明 |
| --- | --- | --- |
| `subtitle` | 字符串 | 副标题 |
| `authors` | 字符串数组 | 全部作者，顺序即署名顺序；书架的 `author` 列仍是显示用的单行字符串 |
| `contributors` | `{ name, role }` 数组 | 译者 `trl`、编者 `edt`、插画 `ill` 等非作者署名，`role` 用 MARC 关系代码 |
| `series` | 字符串 | 丛书名 |
| `seriesIndex` | 数字 | 在丛书中的序号，可为小数 |
| `description` | 字符串 | 简介，纯文本（文件里的 HTML 简介去标签后保存） |
| `publisher` | 字符串 | 出版者 |
| `published` | 字符串 | 出版日期，`YYYY`、`YYYY-MM` 或 `YYYY-MM-DD` |
| `language` | 字符串 | BCP 47 语言标签 |
| `identifiers` | `{ scheme, value }` 数组 | `isbn`、`asin`、`doi`、`uuid` 等；ISBN 去连字符保存 |
| `subjects` | 字符串数组 | 文件或来源给出的主题词，与用户标签分开 |

扩展字段键形如 `<插件 id>.<名称>`，只能由该插件写入；值是不超过 4 KiB 的 JSON。插件在
清单里声明字段的显示名与类型（`text`、`number`、`rating`、`url`、`date`、`list`），宿主
据此渲染。插件卸载后它写过的值保留在数据里（Agent 仍可按键读取），界面因缺少声明而不再
显示，重新安装即恢复。

书名 `title` 与书架作者 `author` 仍是书本身的两列，由 `book.imported` 与
`book.metadataEdited` 维护，不进入下面的来源表。

## 来源与解析

每个字段的值按来源分别保存：`file`（从书文件提取）、`user`（用户或 Agent 编辑）、
`plugin:<id>`（元数据来源插件提供）。解析顺序是 `user` → `file` → 各插件（按插件 id
排序）；取第一个有记录的来源。用户可以把字段显式设为空（记录为 `null`），此时该字段
解析为空，不再回落到文件或插件；“恢复自动”删除用户记录，重新按顺序解析。

扩展字段同样适用：用户可以改写或清空插件给出的扩展字段值。

## 事件

全部为新增事件或已有事件的新增字段，载荷键名不可改：

- `book.metadataExtracted` `{ bookId, fields, version }`：整组替换该书的 `file` 来源值。
  原生导入在 `book.imported` 的同一提交里写入；要靠阅读引擎的格式（PDF、RAR/7z/tar
  漫画、RTF、Markdown）由引擎补全时写入。`version` 是提取器版本，投影到
  `books.metadata_extracted`；低于当前版本且原文件在本机的书在启动时补提取。
- `book.metadataEdited` 新增 `fields`（键 → 值或 `null`）与 `reset`（键数组）：分别写入
  和删除 `user` 来源值。原有 `title`、`author` 不变。
- `book.metadataProvided` `{ bookId, providerId, fields }`：整组替换该插件来源的值；空
  `fields` 表示该来源这次没有找到任何信息。
- `book.tagsChanged` `{ bookId, add?, remove? }`：给一本书加减标签。
- `tag.renamed` `{ from, to }`：所有书上的标签改名；目标已存在即合并。
- `tag.removed` `{ name }`：从所有书上去掉该标签。
- `book.rated` `{ bookId, rating }`：用户自己的评分，0.5 到 5 星、以 0.5 为步长；`null`
  清除。

## 标签

标签以名字为身份：去首尾空白、合并连续空白、小写化后的键相同即同一标签，避免两台设备
各自新建同名标签。显示名沿用该标签第一次出现时的写法，改名时更新。单个标签最长 64 个
字符，一本书最多 64 个标签。标签只存在于书上，没有书用到时自然消失。

书单（collection）仍是书架的分组；标签是多对多的描述，二者并存。

## 合并与删除

- `book.merged`：保留方的每个（字段，来源）记录优先，被合并方只补空缺；标签取并集；
  评分保留方优先，空缺时取被合并方；提取版本取较大者。
- `book.removed`：删除该书的全部来源值与标签。
- 投影可由事件完整重建；新表登记在 `DERIVED_TABLES`，完整备份按领域状态合并。

## 读取面

- 书架读模型带 `rating`、`tags`、`series`、`seriesIndex`。
- 书籍详情、Agent 的书籍概览、插件和本地 API 读取解析后的完整元数据：每个字段给出
  解析值、来源和其他来源的候选值。
- Agent 可以编辑字段、评分、给多本书加减标签、改名和删除标签。
- `ra books show` 输出解析后的元数据、标签与评分。
