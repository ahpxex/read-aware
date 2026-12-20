import { createFileRoute, Link } from "@tanstack/react-router";
import { AndroidReaderPlate } from "../../components/AndroidReaderPlate";
import { TopicPage, type TopicFaq } from "../../components/TopicPage";
import { RELEASES_URL } from "../../lib/releases";

export const Route = createFileRoute("/zh-hant/epub-reader-for-android")({
  head: () => ({
    meta: [
      { title: "ReadAware Android EPUB 閱讀器：免費離線閱讀與 APK 下載" },
      {
        name: "description",
        content:
          "下載 ReadAware 官方簽名 Android APK，離線閱讀 EPUB、MOBI、AZW3、PDF、DOCX 與漫畫。支援劃線筆記、WebDAV 與端對端加密桌面同步。",
      },
    ],
  }),
  component: () => (
    <TopicPage
      locale="zh-hant"
      platform="android"
      title="ReadAware Android EPUB 閱讀器"
      lead="把自己的書帶在手機上。免費、開源、無需註冊即可離線閱讀；需要時，再把書籍、劃線與閱讀進度端對端加密同步到電腦。"
      faqs={FAQS}
    >
      <h2>讀自己的檔案，不綁定任何書城</h2>
      <p>
        ReadAware 直接開啟 EPUB、MOBI、AZW3、FB2、PDF、DOCX、ODT、RTF、Markdown、TXT、HTML 與 CBZ、CBR、CB7、CBT
        漫畫，無需轉檔。書架、劃線、筆記與進度保存在裝置上，沒有廣告，也不必為了看書而註冊帳號。受 DRM
        保護的檔案不支援匯入。
      </p>
      <AndroidReaderPlate locale="zh-hant" />
      <h2>安裝前確認裝置需求</h2>
      <p>
        目前 APK 支援 Android 7.0（API 24）以上的 64 位元 ARM（ARM64）裝置，不提供 32 位元 ARM 或 x86
        版本；較舊系統建議將 Android System WebView 更新至新版。請從<a href={RELEASES_URL}>官方 GitHub Release</a>
        下載已簽名 APK，完整說明見<Link to="/zh-hant/docs/install/">安裝指南</Link>。
      </p>
      <h2>手機與電腦，無縫接續同一段落</h2>
      <p>
        端對端加密同步可在手機與<Link to="/zh-hant/epub-reader-for-windows/">Windows</Link>、macOS、Linux
        之間同步書籍、劃線、筆記、進度與閱讀記憶。可使用 ReadAware 中繼（免費帳號的筆記與進度不限量，書籍檔案 50
        MB；付費方案擴充）或透過 WebDAV 同步外掛連接你自己的 WebDAV 伺服器，伺服器端僅保存密文。
      </p>
      <h2>本機閱讀與遠端 AI 各自獨立</h2>
      <p>
        離線閱讀不需要訂閱。AI 功能需要網路連線，可自備 API Key（無 ReadAware AI 訂閱費，服務商 API
        費用另計），也可選擇內建 AI 的付費方案。詳見<Link to="/zh-hant/pricing/">定價方案</Link>與
        <Link to="/zh-hant/privacy/">隱私政策</Link>。
      </p>
    </TopicPage>
  ),
});

const FAQS: TopicFaq[] = [
  {
    question: "目前在 Google Play 上架了嗎？",
    answer: "尚未上架 Google Play，目前透過官方 GitHub Release 提供已簽名 APK，本頁下載按鈕直接指向最新穩定版。",
  },
  {
    question: "離線閱讀與跨裝置同步都免費嗎？",
    answer:
      "離線閱讀、劃線與筆記完全免費且無需帳號。自架 WebDAV 同步免費；ReadAware 加密中繼的免費帳號可不限量同步筆記與進度，並含 50 MB 書籍檔案空間；更大空間與內建 AI 由付費方案提供。",
  },
  {
    question: "支援哪些 Android 裝置？",
    answer:
      "需要 Android 7.0（API 24）以上且為 64 位元 ARM64 架構的裝置，並建議保持 Android System WebView 為最新版本。",
  },
];
