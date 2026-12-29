import { createFileRoute, Link } from "@tanstack/react-router";
import { Plate } from "@/components/Plate";
import { TopicPage, type TopicFaq } from "@/components/TopicPage";

export const Route = createFileRoute("/zh/koodo-reader-alternative")({
  head: () => ({
    meta: [
      { title: "Koodo Reader 替代：ReadAware 轻量开源阅读器与 WebDAV 同步" },
      {
        name: "description",
        content:
          "寻找更轻量、完全开源的 Koodo Reader 替代？ReadAware 基于 Tauri 2 + Rust，AGPL-3.0 开源，免费提供端到端加密 WebDAV 同步（支持坚果云/Nextcloud）、15 种格式直读与 AI 阅读记忆。",
      },
    ],
  }),
  component: () => (
    <TopicPage
      locale="zh"
      title="更轻、全开源的 Koodo Reader 替代"
      lead="ReadAware 是一款基于 Tauri 2 和 Rust 的免费开源电子书阅读器（AGPL-3.0），覆盖 Windows、macOS、Linux、Android 与 iOS TestFlight 测试版——原文件直读、端到端加密 WebDAV 同步和自带 Key 的 AI 记忆全部开放，没有桌面功能付费墙。"
      faqs={FAQS}
    >
      <h2>Tauri 2 + Rust 原生内核，告别 Electron 内存开销</h2>
      <p>
        Koodo Reader 让很多读者第一次在桌面端用上了清爽的跨平台电子书阅读器，但它基于 Electron
        架构，内存占用偏高，且部分同步与 AI 功能按版本或订阅区分。ReadAware 底层采用 Rust + SQLite 全文检索（Tauri
        2），导入书库时不转换原文件，大书库翻页、筛选和批注依然轻快。
      </p>

      <div className="my-10">
        <Plate
          base="reader"
          locale="zh"
          alt="ReadAware 桌面阅读界面中王小波的《黄金时代》，一句话保持聚焦，其余文字退后。"
          caption="安静的排版、逐句专注阅读与持久批注。"
        />
      </div>

      <h2>Koodo Reader 与 ReadAware 对比</h2>
      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th />
              <th>Koodo Reader</th>
              <th>ReadAware</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>桌面架构</td>
              <td>Electron（并提供网页版）</td>
              <td>Tauri 2 + Rust 本地 SQLite 存储</td>
            </tr>
            <tr>
              <td>开源与功能边界</td>
              <td>AGPL-3.0 核心 + 商业版云同步 / AI</td>
              <td>AGPL-3.0 开源，阅读器、插件与 WebDAV 同步全部免费</td>
            </tr>
            <tr>
              <td>WebDAV 自建同步</td>
              <td>支持（随版本/方案差异）</td>
              <td>免费官方 WebDAV 同步插件，端到端加密，支持坚果云与 Nextcloud</td>
            </tr>
            <tr>
              <td>官方云同步</td>
              <td>Koodo Cloud</td>
              <td>ReadAware 端到端加密中继（免费账户笔记与进度不限量，书籍文件 50 MB，付费扩容）</td>
            </tr>
            <tr>
              <td>支持格式（无 DRM）</td>
              <td>EPUB、PDF、MOBI、AZW3、FB2、CBZ/CBR、TXT、DOCX、MD 等</td>
              <td>EPUB、MOBI、AZW3、FB2、PDF、DOCX、ODT、RTF、Markdown、TXT、HTML、CBZ/CBR/CB7/CBT</td>
            </tr>
            <tr>
              <td>AI 能力</td>
              <td>内置 AI 翻译与对话</td>
              <td>跨书持久阅读记忆，自带 Key 零订阅费，可选 Pro/Max 内置 AI</td>
            </tr>
            <tr>
              <td>存量数据迁移</td>
              <td>直接导入电子书文件</td>
              <td>直接导入文件 + Calibre 书库导入 + Kindle / KOReader / Kobo 划线导入</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2>免费且端到端加密的 WebDAV 同步（支持坚果云、Nextcloud）</h2>
      <p>
        如果你已经在用坚果云、Nextcloud 或自建 NAS 的 WebDAV，在 ReadAware 插件市场启用官方 <strong>WebDAV 同步</strong>
        插件即可使用。书籍、划线、笔记、阅读进度与 AI 记忆在离开设备前会先用你的口令完成端到端加密，WebDAV
        服务器只存密文；整个过程完全免费，不需要注册 ReadAware 账号。如果不想自己折腾服务器，也可以使用 ReadAware
        加密中继：免费账户的笔记与进度同步不限量，另含 50 MB 书籍文件额度。
      </p>

      <h2>不止于看书：书库管理、AI 记忆与迁移</h2>
      <p>
        ReadAware 把日常书库管理（标签、丛书、半星评分、批量编辑、Open Library 封面补全和{" "}
        <Link to="/zh/calibre-alternative/">Calibre 书库直导</Link>）与
        <Link to="/zh/ai-ebook-reader/">懂你书架的 AI 阅读记忆</Link>
        融在同一个应用里，并支持在 <Link to="/zh/epub-reader-for-windows/">Windows</Link>、macOS、Linux 与{" "}
        <Link to="/zh/epub-reader-for-android/">Android</Link> 之间同步。如果你需要纯浏览器网页版阅读，Koodo Reader 的
        Web 端仍然适合你；如果你想要一个轻快、离线优先、完全掌控数据的本地客户端，可以试试 ReadAware。
      </p>
    </TopicPage>
  ),
});

const FAQS: TopicFaq[] = [
  {
    question: "ReadAware 的 WebDAV 同步收费吗？",
    answer:
      "完全免费。启用内置插件市场里的官方 WebDAV 同步插件，连接坚果云、Nextcloud 或任意标准 WebDAV 服务器即可进行端到端加密同步，无需注册 ReadAware 账号。",
  },
  {
    question: "ReadAware 有像 Koodo Reader 那样的网页版吗？",
    answer:
      "没有。ReadAware 专注本地优先的原生应用（Windows、macOS、Linux、Android 与 iOS TestFlight 测试版），书库和数据库保存在设备本地，断网也能完整阅读与搜索。",
  },
  {
    question: "我之前用 Koodo Reader 整理的 EPUB、MOBI、PDF 和漫画都能直接打开吗？",
    answer:
      "可以。无 DRM 的 EPUB、MOBI、AZW3、FB2、PDF、DOCX、ODT、RTF、Markdown、TXT、HTML 以及 CBZ、CBR、CB7、CBT 漫画都可直接导入阅读，无需转换格式。",
  },
  {
    question: "AI 功能怎么收费？",
    answer:
      "自带 API Key（BYOK）在任何方案下都不收 ReadAware 费用，由你选择的模型服务商按量计费。可选的 Pro 和 Max 付费方案提供免配置的内置 AI 额度与更大的加密中继同步空间。",
  },
];
