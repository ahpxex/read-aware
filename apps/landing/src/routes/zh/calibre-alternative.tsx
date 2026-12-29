import { createFileRoute, Link } from "@tanstack/react-router";
import { Plate } from "@/components/Plate";
import { TopicPage, type TopicFaq } from "@/components/TopicPage";

export const Route = createFileRoute("/zh/calibre-alternative")({
  head: () => ({
    meta: [
      { title: "Calibre 替代：ReadAware 开源电子书管理与阅读器" },
      {
        name: "description",
        content:
          "ReadAware 是免费开源的 Calibre 替代品，支持 Windows、macOS、Linux 和 Android：标签、丛书、评分、批量编辑，原文件直接阅读无需转换，在电脑上还能一键导入 Calibre 书库。",
      },
    ],
  }),
  component: () => (
    <TopicPage
      locale="zh"
      title="Calibre 的现代替代：既能管书，也好读书"
      lead="ReadAware 是一款免费开源的电子书管理与阅读软件，支持 Windows、macOS、Linux 和 Android。Calibre 里常用的元数据、标签、丛书、评分和批量编辑它都有；电子书原文件直接打开，不用转换格式；在电脑上，内置插件还能把整个 Calibre 书库搬过来。"
      faqs={FAQS}
    >
      <h2>不只是阅读器，也是书库管理工具</h2>
      <p>
        可以一本本导入，也可以一次导入整个文件夹。ReadAware
        会读取书文件里自带的元数据：书名、作者及其排序名、丛书和序号、出版社、出版日期、语言、ISBN 等标识符和简介，包括
        Calibre 保存 EPUB
        时写进去的丛书和作者排序信息。任何字段都能手动修改，你改的值优先；恢复默认后又会显示文件里的值。
      </p>
      <ul>
        <li>
          <strong>标签和评分：</strong>标签用任何语言都行，可以在一个地方统一改名或合并；评分精确到半颗星。
        </li>
        <li>
          <strong>批量编辑：</strong>选中多本书，一次性设置作者、丛书、出版社、语言、标签或评分。
        </li>
        <li>
          <strong>收藏集和排序：</strong>用收藏集给书架分组；可按作者排序名、书名、加入时间或阅读进度排序。
        </li>
        <li>
          <strong>封面和书目信息：</strong>可以换成自己选的封面图。内置的 Open Library
          插件会在你需要时补上出版社、出版日期、简介和封面。
        </li>
        <li>
          <strong>重复导入：</strong>导入书架上已有的同一个文件时会被识别出来，不会多出一本。
        </li>
      </ul>

      <h2>Calibre 与 ReadAware 对比</h2>
      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th />
              <th>Calibre</th>
              <th>ReadAware</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>元数据、标签、丛书、评分</td>
              <td>有</td>
              <td>有</td>
            </tr>
            <tr>
              <td>批量编辑</td>
              <td>有</td>
              <td>有</td>
            </tr>
            <tr>
              <td>找书</td>
              <td>搜索语法、虚拟书库</td>
              <td>收藏集、分组和排序，或直接用自然语言问 AI 助手</td>
            </tr>
            <tr>
              <td>阅读</td>
              <td>单独的阅读器窗口</td>
              <td>应用的核心：划线、笔记、阅读进度</td>
            </tr>
            <tr>
              <td>格式转换</td>
              <td>有</td>
              <td>不需要：原文件直接打开</td>
            </tr>
            <tr>
              <td>多设备</td>
              <td>内容服务器、发送到设备</td>
              <td>端到端加密同步（ReadAware 中继或自建 WebDAV），桌面、Android 与 iOS 测试版</td>
            </tr>
            <tr>
              <td>开源协议</td>
              <td>GPL-3.0</td>
              <td>AGPL-3.0</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2>找书不用学搜索语法</h2>
      <p>
        在 Calibre 里，熟练用户会学它的搜索语法、保存虚拟书库。在 ReadAware 里直接问 AI
        助手就行：“我评了四星以上、还没读的书有哪些？”“把加缪的书都打上存在主义标签”“把科幻文件夹里导入的书放进一个收藏集”。它能按文字、标签、评分、阅读状态、格式和收藏集筛选书架，帮你改元数据和标签，也能在一本书的正文里搜索。AI
        助手需要你自带 API Key 或使用付费方案；不用 AI 时，书库管理和阅读功能完全可用。
      </p>

      <h2>读书才是重点</h2>
      <p>
        EPUB、MOBI、AZW3、FB2、PDF、DOCX、ODT、RTF、Markdown、TXT、HTML 以及 CBZ、CBR、CB7、CBT
        漫画都在同一个阅读器里打开，共用划线、笔记和阅读进度。不做格式转换，导入的是什么文件，留下的就是什么文件。可重排的电子书能调整字体、行距和页边距；PDF
        和漫画保留原有版式。也支持从 Kindle（<code>My Clippings.txt</code>）、KOReader（<code>.sdr</code> 边车文件）和
        Kobo（<code>KoboReader.sqlite</code>）导入已有的划线和笔记。
      </p>

      <div className="my-10">
        <Plate
          base="library"
          locale="zh"
          alt="ReadAware 书架界面，摆着《红楼梦》《彷徨》《黄金时代》等书的封面。"
          caption="ReadAware 桌面版书架。"
        />
      </div>

      <h2>把 Calibre 书库搬过来</h2>
      <p>
        桌面版内置的 <strong>Calibre Import</strong>（Calibre 导入）插件可以一次迁移整个 Calibre 书库。选择你的 Calibre
        书库文件夹，插件会直接读取 Calibre 自己的数据库（<code>metadata.db</code>），不需要安装或打开
        Calibre，也不会改动文件夹里的任何东西。每本书会带过来：
      </p>
      <ul>
        <li>书文件：每本书一个文件，优先选 ReadAware 读得最好的格式，其余格式跳过并列出</li>
        <li>书名、作者和作者排序名、丛书和序号</li>
        <li>标签和你的评分</li>
        <li>出版社、出版日期、语言、ISBN 等标识符和简介</li>
        <li>你在 Calibre 里设置的封面</li>
      </ul>
      <p>
        以后再运行一次，只会导入 Calibre 里新增的书。Calibre
        的自定义列、它自己的批注，以及虚拟书库和保存的搜索不会迁移。
      </p>

      <h2>ReadAware 有意不做的事</h2>
      <ul>
        <li>
          <strong>格式转换：</strong>支持的格式都按原样阅读，没有需要转换的东西。
        </li>
        <li>
          <strong>多个书库、同一本书存多种格式：</strong>只有一个书架，每本书一个文件。
        </li>
        <li>
          <strong>发送到设备和内容服务器：</strong>设备之间通过加密同步共享书库。
        </li>
        <li>
          <strong>去除 DRM：</strong>只读取无 DRM 的文件，遇到受保护的文件会明确提示。
        </li>
      </ul>
      <p>
        如果你离不开其中某一项，Calibre 依然是好工具。如果你要的是整理并真正阅读一个无 DRM 的书库，ReadAware
        把两件事放在了一起。也可以看看 <Link to="/zh/epub-reader-for-windows/">Windows 版</Link>和
        <Link to="/zh/epub-reader-for-android/">Android 版</Link>的介绍。
      </p>
    </TopicPage>
  ),
});

const FAQS: TopicFaq[] = [
  {
    question: "导入书库需要先安装 Calibre 吗？",
    answer:
      "不需要。Calibre Import 插件会自己读取书库文件夹和其中的 metadata.db 文件，Calibre 不用安装也不用打开。插件只读取这个文件夹，不会修改。",
  },
  {
    question: "同一本书在 Calibre 里有多种格式怎么办？",
    answer:
      "ReadAware 每本书只保留一个文件。插件会导入 ReadAware 读得最好的那个格式，比如同时有 EPUB 和 MOBI 时选 EPUB，并列出跳过的格式。",
  },
  {
    question: "导入后还能继续用 Calibre 吗？",
    answer: "可以。Calibre 书库保持原样，之后再运行导入，只会带来上次之后在 Calibre 里新增的书。",
  },
  {
    question: "ReadAware 收费吗？",
    answer:
      "书库管理、阅读、划线、笔记和插件都免费，并以 AGPL-3.0 协议开源。免费账户可通过加密中继不限量同步笔记与进度，另含 50 MB 书籍文件空间；付费方案扩容并可包含内置 AI。",
  },
];
