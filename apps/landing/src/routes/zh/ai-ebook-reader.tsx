import { createFileRoute, Link } from "@tanstack/react-router";
import { Plate } from "@/components/Plate";
import { TopicPage, type TopicFaq } from "@/components/TopicPage";

export const Route = createFileRoute("/zh/ai-ebook-reader")({
  head: () => ({
    meta: [
      { title: "ReadAware AI 电子书阅读器：本地优先与持久阅读记忆" },
      {
        name: "description",
        content:
          "免费开源的 AI 电子书阅读器，支持 Windows、macOS、Linux 与 Android。基于本地书库构建跨书阅读记忆，支持自带 API Key 零订阅费使用，原文件直读无需上传云端。",
      },
    ],
  }),
  component: () => (
    <TopicPage
      locale="zh"
      title="真正懂你书架的 AI 电子书阅读器"
      lead="大多数 AI 阅读工具只是一次性的文档聊天窗口。ReadAware 是一款免费开源、本地优先的跨平台电子书阅读器：书和笔记留在你的设备上，可选 AI 从你读过的书、划线和问题里沉淀出持久记忆，支持自带 API Key 免费使用。"
      faqs={FAQS}
    >
      <h2>跨书阅读记忆，而不是一次性聊天记录</h2>
      <p>
        把书丢进网页聊天工具，关掉标签页后上下文就断了。ReadAware
        会把你在阅读中留下的划线、笔记、提问和阅读进度沉淀为本地 SQLite
        里的结构化阅读记忆，并结合全文检索按相关度召回。你可以追问当前段落的典故、回忆十章前出场的人物，或者把书架上三本不同书籍里反复出现的主题串起来——它不会机械重放冗长的聊天历史，而是在需要的那一刻带回真正相关的上下文。
      </p>

      <div className="my-10">
        <Plate
          base="memory"
          locale="zh"
          alt="ReadAware 伴读扫过书架与近期阅读，点出贯穿其中的那条线索。"
          caption="伴读凭你自己的书架、划线与阅读记录作答。"
        />
      </div>

      <h2>先是一本好读的书，需要时才唤出 AI</h2>
      <p>
        AI 不会喧宾夺主。底层是一个安静、离线可用的电子书阅读器，无需转码直接打开无 DRM 的
        EPUB、MOBI、AZW3、FB2、PDF、DOCX、ODT、RTF、Markdown、TXT、HTML 以及 CBZ、CBR、CB7、CBT
        漫画。支持逐句专注阅读、标签、丛书、评分、批量元数据编辑，以及从
        <Link to="/zh/calibre-alternative/">Calibre 书库</Link> 和 Kindle、KOReader、Kobo 导入高亮。即使完全不配
        AI，阅读和书库管理也完整可用。
      </p>

      <h2>与其他 AI 阅读工具的对比</h2>
      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th />
              <th>ReadAware</th>
              <th>NotebookLM / ChatPDF</th>
              <th>Readwise Reader</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>核心形态</td>
              <td>本地优先桌面与移动端电子书阅读器</td>
              <td>云端网页文档问答工作台</td>
              <td>云端稍后阅读与订阅应用</td>
            </tr>
            <tr>
              <td>原文件与离线阅读</td>
              <td>书库保存在本地磁盘，完全离线可读</td>
              <td>依赖上传云端与联网使用</td>
              <td>云端书库，支持离线缓存</td>
            </tr>
            <tr>
              <td>跨书阅读记忆</td>
              <td>本地持久记忆 + SQLite 全文检索，贯穿整个书架</td>
              <td>按单个笔记本或单份文档隔离</td>
              <td>书摘回顾与单次提示词辅助</td>
            </tr>
            <tr>
              <td>自带 API Key（BYOK）</td>
              <td>支持，所有方案不收 ReadAware AI 订阅费</td>
              <td>不支持</td>
              <td>不支持</td>
            </tr>
            <tr>
              <td>插件扩展 AI 工具</td>
              <td>沙箱插件可向伴读提供新工具</td>
              <td>固定内置功能</td>
              <td>固定内置提示词</td>
            </tr>
            <tr>
              <td>开源协议</td>
              <td>AGPL-3.0 开源</td>
              <td>闭源</td>
              <td>闭源</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2>沙箱插件为伴读增加新能力</h2>
      <p>
        ReadAware 内置的<Link to="/zh/docs/plugins/">沙箱插件系统</Link>
        同时扩展阅读器与 AI 助手：词典插件支持流式上下文释义、TTS 朗读、RSS 订阅源、Open Library
        书目补全，插件还可以按权限把新工具交给伴读使用。
      </p>

      <h2>把隐私边界说清楚：本地存储不等于 AI 离线推理</h2>
      <p>
        你的书库、划线、笔记和阅读记忆保存在本机；跨设备同步通过 ReadAware 中继（免费账户笔记与进度不限量，书籍文件 50
        MB）或 WebDAV 同步插件（Nextcloud、坚果云等，免费且无需 ReadAware 账号）进行端到端加密。但调用 AI
        需要联网：ReadAware 会把与当前问题相关的段落、记忆和提示词通过 HTTPS 发送给你选择的远程模型服务商。自带 API Key
        直接连向你的服务商，不经 ReadAware 计费；Pro 和 Max 的内置 AI 经中继转发，不记录也不存储请求内容，仅计量
        token。详见
        <Link to="/zh/pricing/">方案与价格</Link>和<Link to="/zh/privacy/">隐私政策</Link>。
      </p>
    </TopicPage>
  ),
});

const FAQS: TopicFaq[] = [
  {
    question: "使用 AI 功能必须向 ReadAware 付费吗？",
    answer:
      "不需要。所有方案都支持自带 API Key（BYOK），ReadAware 不收任何 AI 订阅费，仅由你选择的模型服务商按 API 用量计费。如果不想自己配 Key，也可以选择包含内置 AI 额度的 Pro 或 Max 方案。",
  },
  {
    question: "AI 推理是在本地离线运行的吗？",
    answer:
      "不是。本地阅读、搜索、划线和笔记完全离线，但向 AI 助手提问时，需要联网并将相关段落与上下文发送给你选定的远程模型服务商。",
  },
  {
    question: "AI 会把我的整个书架都上传出去吗？",
    answer:
      "不会。书籍和阅读记忆保存在你设备上的 SQLite 数据库中；提问时只按相关性检索并发送必要上下文，不会把整库文件上传到模型服务商。",
  },
  {
    question: "哪些电子书格式可以用 AI 伴读？",
    answer:
      "无 DRM 的 EPUB、MOBI、AZW3、FB2、PDF、DOCX、ODT、RTF、Markdown、TXT 和 HTML 共用同一套阅读、划线与 AI 上下文能力，无需先转换格式。",
  },
  {
    question: "完全不用 AI 可以正常读书吗？",
    answer: "可以。不填任何 API Key 也不登录账号，ReadAware 就是一款完整的免费开源离线电子书阅读器与书库管理工具。",
  },
];
