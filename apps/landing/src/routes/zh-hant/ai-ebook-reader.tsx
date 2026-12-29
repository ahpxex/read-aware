import { createFileRoute, Link } from "@tanstack/react-router";
import { Plate } from "@/components/Plate";
import { TopicPage, type TopicFaq } from "@/components/TopicPage";

export const Route = createFileRoute("/zh-hant/ai-ebook-reader")({
  head: () => ({
    meta: [
      { title: "ReadAware AI 電子書閱讀器：本機優先與持久閱讀記憶" },
      {
        name: "description",
        content:
          "免費開源的 AI 電子書閱讀器，支援 Windows、macOS、Linux 與 Android。基於本機書庫建立跨書閱讀記憶，支援自備 API Key 零訂閱費使用，原檔直讀無需上傳雲端。",
      },
    ],
  }),
  component: () => (
    <TopicPage
      locale="zh-hant"
      title="真正懂你書架的 AI 電子書閱讀器"
      lead="多數 AI 閱讀工具只是一次性的檔案聊天視窗。ReadAware 是一款免費開源、本地優先的跨平台電子書閱讀器：書籍與筆記留在你的裝置上，可選 AI 從你讀過的書、劃線與問題中沉澱出持久記憶，自備 API Key 即可免費使用。"
      faqs={FAQS}
    >
      <h2>跨書閱讀記憶，而非一次性聊天紀錄</h2>
      <p>
        把電子書丟進網頁聊天機器人，關掉分頁後脈絡就斷了。ReadAware
        會把你在閱讀中留下的劃線、筆記、提問與閱讀進度沉澱為本機 SQLite
        裡的結構化閱讀記憶，並結合全文檢索按相關度召回。你可以追問眼前段落的背景、回想十章前出現的人物，或把書架上三本不同書籍裡反覆出現的主題串起來——它不重播冗長對話，而是在需要的瞬間帶回真正相關的上下文。
      </p>

      <div className="my-10">
        <Plate
          base="memory"
          locale="zh-hant"
          alt="ReadAware 伴讀檢視讀者的書架與近期閱讀，並指出貫穿其中的脈絡。"
          caption="伴讀依據你自己的書架、劃線與閱讀紀錄作答。"
        />
      </div>

      <h2>先是一本好讀的書，需要時再喚出 AI</h2>
      <p>
        AI 不會搶走頁面的焦點。底層是一個安靜、離線可用的電子書閱讀器，無需轉檔直接開啟無 DRM 的
        EPUB、MOBI、AZW3、FB2、PDF、DOCX、ODT、RTF、Markdown、TXT、HTML 與 CBZ、CBR、CB7、CBT
        漫畫。支援逐句專注閱讀、標籤、叢書、評分、批次編輯，以及從
        <Link to="/zh-hant/calibre-alternative/">Calibre 書庫</Link> 與 Kindle、KOReader、Kobo 匯入重點。即使完全不設定
        AI，閱讀與書庫管理也完整可用。
      </p>

      <h2>與其他 AI 閱讀工具比較</h2>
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
              <td>核心定位</td>
              <td>本地優先桌面與行動端電子書閱讀器</td>
              <td>雲端網頁文件問答工作台</td>
              <td>雲端稍後閱讀與訂閱服務</td>
            </tr>
            <tr>
              <td>原檔與離線閱讀</td>
              <td>書庫儲存在本機磁碟，完全離線可讀</td>
              <td>需上傳雲端並連線使用</td>
              <td>雲端書庫，提供離線快取</td>
            </tr>
            <tr>
              <td>跨書閱讀記憶</td>
              <td>本機持久記憶 + SQLite 全文檢索，貫穿整個書架</td>
              <td>依單一筆記本或單一檔案隔離</td>
              <td>書摘回顧與單次提示詞輔助</td>
            </tr>
            <tr>
              <td>自備 API Key（BYOK）</td>
              <td>支援，所有方案不收 ReadAware AI 訂閱費</td>
              <td>不支援</td>
              <td>不支援</td>
            </tr>
            <tr>
              <td>外掛擴充 AI 工具</td>
              <td>沙箱外掛可交給伴讀新工具</td>
              <td>固定內建功能</td>
              <td>固定內建提示詞</td>
            </tr>
            <tr>
              <td>授權方式</td>
              <td>AGPL-3.0 開源</td>
              <td>閉源</td>
              <td>閉源</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2>清楚說明隱私邊界：本機儲存不等於 AI 離線推論</h2>
      <p>
        你的書庫、劃線、筆記與閱讀記憶都儲存在本機；跨裝置同步可透過 ReadAware 中繼（免費帳號筆記與進度不限量，書籍檔案
        50 MB）或 WebDAV 同步外掛（Nextcloud 等，免費且無需 ReadAware 帳號）進行端對端加密。呼叫 AI
        時需要連線，ReadAware 只會將與問題相關的段落、記憶與提示詞經由 HTTPS 傳送給你選擇的遠端模型服務商。自備 Key
        直接連向服務商，不收 ReadAware 訂閱費；Pro 與 Max 的內建 AI 經中繼轉發，不記錄也不儲存請求內容，僅計量
        token。詳見
        <Link to="/zh-hant/pricing/">方案定價</Link>與<Link to="/zh-hant/privacy/">隱私政策</Link>。
      </p>
    </TopicPage>
  ),
});

const FAQS: TopicFaq[] = [
  {
    question: "使用 AI 功能必須向 ReadAware 付費嗎？",
    answer:
      "不需要。所有方案皆支援自備 API Key（BYOK），ReadAware 不收取任何 AI 訂閱費，僅由模型服務商依 API 用量計費。若不想自行設定 Key，也可選擇內含 AI 額度的 Pro 或 Max 方案。",
  },
  {
    question: "AI 推論是在本機離線執行的嗎？",
    answer:
      "不是。離線閱讀、搜尋、劃線與筆記完全在本機完成，但向 AI 助手提問時會連線，將相關段落與上下文傳送至你所選的遠端模型服務商。",
  },
  {
    question: "AI 會把整個書庫都上傳出去嗎？",
    answer:
      "不會。書籍與閱讀記憶保存在裝置本機的 SQLite 資料庫中；提問時僅按相關度檢索並傳送必要上下文，不會上傳整座書庫。",
  },
  {
    question: "完全不用 AI 可以正常讀書嗎？",
    answer: "可以。不填任何 API Key 也不需登入帳號，ReadAware 就是一款完整的免費開源離線電子書閱讀器與書庫管理工具。",
  },
];
