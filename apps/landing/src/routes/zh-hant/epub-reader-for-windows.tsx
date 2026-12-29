import { createFileRoute, Link } from "@tanstack/react-router";
import { Plate } from "@/components/Plate";
import { TopicPage, type TopicFaq } from "@/components/TopicPage";
import { RELEASES_URL } from "@/lib/releases";

export const Route = createFileRoute("/zh-hant/epub-reader-for-windows")({
  head: () => ({
    meta: [
      { title: "ReadAware Windows EPUB 閱讀器：免費開源，支援 PDF 與漫畫" },
      {
        name: "description",
        content:
          "在 Windows 上用 ReadAware 免費離線閱讀 EPUB、MOBI、AZW3、PDF、DOCX 與漫畫。下載 x64 安裝程式、MSI 或免安裝版，了解 SmartScreen 提示與端對端加密同步。",
      },
    ],
  }),
  component: () => (
    <TopicPage
      locale="zh-hant"
      platform="windows"
      title="ReadAware Windows EPUB 閱讀器"
      lead="一款免費開源的桌面閱讀器，直接開啟自己的電子書。閱讀、劃線與筆記全在本機完成，需要時可搭配 AI 閱讀記憶與端對端加密同步。"
      faqs={FAQS}
    >
      <h2>電子書、文件與漫畫放在同一個書架</h2>
      <p>
        ReadAware 直接讀取 EPUB、MOBI、AZW3、FB2、PDF、DOCX、ODT、RTF、Markdown、TXT、HTML 以及 CBZ、CBR、CB7、CBT
        漫畫，無需轉檔。可重排電子書支援自訂字型、行距與頁邊距；PDF
        與漫畫保留原本版面。所有格式共用書架、劃線與閱讀進度，受 DRM 保護的檔案除外。
      </p>
      <div className="my-8">
        <Plate
          base="reader"
          locale="zh-hant"
          alt="ReadAware 桌面閱讀介面中邱妙津的《鱷魚手記》，一個句子被聚焦，其餘文字退後。"
          caption="ReadAware 桌面版實際閱讀介面。"
        />
      </div>
      <h2>安裝程式、MSI 與免安裝 ZIP 怎麼選</h2>
      <p>
        一般安裝選 x64 EXE；需透過 Windows Installer 部署時選 MSI；只想解壓執行則選免安裝 ZIP。所有版本皆發佈於
        <a href={RELEASES_URL}>官方 GitHub Release</a>，詳細步驟請看
        <Link to="/zh-hant/docs/install/">安裝指南</Link>。
      </p>
      <h2>關於 Windows SmartScreen 提示</h2>
      <p>
        目前 Windows
        版本尚未進行程式碼簽名，首次執行時系統可能顯示無法辨識發行者。請確認來源為官方發行頁面，勿對來歷不明的檔案略過警告。macOS
        版本已完成 Apple 簽名與公證。
      </p>
      <h2>離線優先，需要時再同步或啟用 AI</h2>
      <p>
        無需帳號即可匯入、閱讀與作筆記。可選端對端加密同步讓你在
        <Link to="/zh-hant/epub-reader-for-android/">Android 手機</Link>
        接著讀：可使用 ReadAware 中繼（免費帳號筆記與進度不限量，書籍檔案 50 MB，付費擴充）或透過 WebDAV 同步外掛連接
        Nextcloud 等自架伺服器，無需 ReadAware 帳號。詳見<Link to="/zh-hant/pricing/">定價方案</Link>與
        <Link to="/zh-hant/privacy/">隱私政策</Link>。
      </p>
    </TopicPage>
  ),
});

const FAQS: TopicFaq[] = [
  {
    question: "可以開啟 Kindle 的電子書嗎？",
    answer: "支援無 DRM 的 MOBI 與 AZW3 檔案，不移除也不繞過 DRM。書城購買的受保護檔案可能無法開啟。",
  },
  {
    question: "有 Windows ARM64 原生安裝包嗎？",
    answer: "目前 Windows 發行版本為 x64，尚未提供獨立的原生 ARM64 安裝包。",
  },
  {
    question: "不設定 AI 也能正常閱讀嗎？",
    answer: "可以。匯入、閱讀、全文搜尋、劃線與筆記全在本機離線完成；只有主動使用遠端 AI 或同步時才需要網路。",
  },
];
