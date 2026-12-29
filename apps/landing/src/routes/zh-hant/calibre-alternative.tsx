import { createFileRoute, Link } from "@tanstack/react-router";
import { Plate } from "@/components/Plate";
import { TopicPage, type TopicFaq } from "@/components/TopicPage";

export const Route = createFileRoute("/zh-hant/calibre-alternative")({
  head: () => ({
    meta: [
      { title: "Calibre 替代：ReadAware 開源電子書管理與閱讀器" },
      {
        name: "description",
        content:
          "ReadAware 是免費開源的 Calibre 替代方案，支援 Windows、macOS、Linux 與 Android：標籤、叢書、評分、批次編輯、原檔直讀無需轉檔，並可從電腦直接匯入 Calibre 書庫。",
      },
    ],
  }),
  component: () => (
    <TopicPage
      locale="zh-hant"
      title="Calibre 的現代替代：既能管書，也好讀書"
      lead="ReadAware 是一款免費開源的電子書管理與閱讀器，支援 Windows、macOS、Linux 與 Android。Calibre 常用的中繼資料、標籤、叢書、評分與批次編輯它都有；電子書原檔直接開啟、無需轉檔；在桌面版還可透過內建外掛直接搬來整個 Calibre 書庫。"
      faqs={FAQS}
    >
      <h2>不只是閱讀器，也是書庫管理工具</h2>
      <p>
        可單本匯入，也能一次匯入整個資料夾。ReadAware
        會讀取書籍檔案內建的中繼資料——書名、作者與作者排序名、叢書與序號、出版社、出版日期、語言、ISBN
        等識別碼與簡介，包含 Calibre 儲存 EPUB 時寫入的叢書與排序欄位。任何欄位都可手動修改，也能一鍵還原為檔案原值。
      </p>
      <ul>
        <li>
          <strong>標籤與評分：</strong>支援多語標籤集中改名與合併，並提供半星評分。
        </li>
        <li>
          <strong>批次編輯：</strong>一次選取多本書，統一設定作者、叢書、出版社、語言、標籤或評分。
        </li>
        <li>
          <strong>收藏集與排序：</strong>以收藏集整理書架，依作者排序名、書名、加入時間或閱讀進度排序。
        </li>
        <li>
          <strong>封面與書目資料：</strong>可自訂封面，內建 Open Library 外掛也可協助補齊出版社、日期、簡介與封面。
        </li>
        <li>
          <strong>重複匯入辨識：</strong>匯入書架已存在的同一檔案時會自動辨識，不產生重複項目。
        </li>
      </ul>

      <h2>Calibre 與 ReadAware 比較</h2>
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
              <td>中繼資料、標籤、叢書、評分</td>
              <td>有</td>
              <td>有</td>
            </tr>
            <tr>
              <td>批次編輯</td>
              <td>有</td>
              <td>有</td>
            </tr>
            <tr>
              <td>找書方式</td>
              <td>搜尋語法、虛擬書庫</td>
              <td>收藏集、分組排序，或直接用自然語言問 AI 助手</td>
            </tr>
            <tr>
              <td>閱讀體驗</td>
              <td>獨立的閱讀器視窗</td>
              <td>應用核心：劃線、筆記、閱讀進度與跨書記憶</td>
            </tr>
            <tr>
              <td>格式轉換</td>
              <td>有</td>
              <td>不需要：原檔直接開啟</td>
            </tr>
            <tr>
              <td>跨裝置同步</td>
              <td>內容伺服器、傳送到裝置</td>
              <td>端對端加密同步（ReadAware 中繼或自架 WebDAV）</td>
            </tr>
            <tr>
              <td>開源授權</td>
              <td>GPL-3.0</td>
              <td>AGPL-3.0</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2>把 Calibre 書庫與其他裝置的重點搬過來</h2>
      <p>
        桌面版內建 <strong>Calibre Import</strong> 外掛，直接讀取 Calibre 書庫資料夾裡的 <code>metadata.db</code>
        ，無需安裝或開啟 Calibre，也不會修改原資料夾任何檔案。同時也支援從 Kindle（
        <code>My Clippings.txt</code>）、KOReader（<code>.sdr</code> 邊車檔案）與 Kobo（
        <code>KoboReader.sqlite</code>）匯入已有的劃線與筆記。
      </p>

      <div className="my-10">
        <Plate
          base="library"
          locale="zh-hant"
          alt="ReadAware 書架介面，擺著《紅樓夢》《徬徨》《鱷魚手記》等書的封面。"
          caption="ReadAware 桌面版書架。"
        />
      </div>

      <h2>ReadAware 有意不做的事</h2>
      <ul>
        <li>
          <strong>格式轉換：</strong>支援的格式（EPUB、MOBI、AZW3、FB2、PDF、DOCX、ODT、RTF、Markdown、CBZ/CBR/CB7/CBT
          等）全部直接開啟。
        </li>
        <li>
          <strong>多重書庫與同書多格式：</strong>專注單一書架，每本書保留一份原始檔案。
        </li>
        <li>
          <strong>內容伺服器與傳送到裝置：</strong>裝置間透過端對端加密中繼或 WebDAV 同步。
        </li>
        <li>
          <strong>移除 DRM：</strong>只讀取無 DRM 檔案，遇到受保護檔案會明確提示。
        </li>
      </ul>
      <p>
        你也可以查看 <Link to="/zh-hant/epub-reader-for-windows/">Windows 版</Link>、
        <Link to="/zh-hant/epub-reader-for-android/">Android 版</Link>與
        <Link to="/zh-hant/ai-ebook-reader/">AI 閱讀記憶</Link>的完整介紹。
      </p>
    </TopicPage>
  ),
});

const FAQS: TopicFaq[] = [
  {
    question: "匯入書庫需要先安裝 Calibre 嗎？",
    answer:
      "不需要。Calibre Import 外掛會直接讀取書庫資料夾與其中的 metadata.db，Calibre 不需安裝也不需開啟，原資料夾只會被唯讀掃描，不會遭到更動。",
  },
  {
    question: "同一本書在 Calibre 裡有多種格式怎麼辦？",
    answer:
      "ReadAware 每本書保留一個檔案。外掛會優先匯入 ReadAware 支援最好的格式（例如同時有 EPUB 與 MOBI 時選 EPUB），並列出跳過的格式。",
  },
  {
    question: "匯入後還能繼續使用 Calibre 嗎？",
    answer: "可以。原 Calibre 書庫保持不變，之後再次執行匯入時，只會帶入上次之後新增的書籍。",
  },
  {
    question: "ReadAware 收費嗎？",
    answer:
      "書庫管理、閱讀、劃線、筆記、外掛與 WebDAV 自架同步都免費，並以 AGPL-3.0 開源。免費帳號另可透過加密中繼不限量同步筆記與進度，並含 50 MB 書籍檔案空間；付費方案擴充容量並可包含內建 AI。",
  },
];
