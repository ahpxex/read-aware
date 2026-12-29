import { createFileRoute, Link } from "@tanstack/react-router";
import { Plate } from "@/components/Plate";
import { TopicPage, type TopicFaq } from "@/components/TopicPage";

export const Route = createFileRoute("/ja/calibre-alternative")({
  head: () => ({
    meta: [
      { title: "Calibre の代替：ReadAware オープンソース電子書籍管理・リーダー" },
      {
        name: "description",
        content:
          "Windows・macOS・Linux・Android 対応の無料オープンソース Calibre 代替アプリ。タグ・シリーズ・評価・一括編集、変換不要の直読、Calibre ライブラリ取り込みに対応。",
      },
    ],
  }),
  component: () => (
    <TopicPage
      locale="ja"
      title="蔵書管理も読書もひとつでこなす、モダンな Calibre の代替"
      lead="ReadAware は Windows・macOS・Linux・Android 対応の無料オープンソース電子書籍リーダー兼書庫管理アプリです。メタデータ、タグ、シリーズ、評価、一括編集を備え、原ファイルを変換せずに直接読めます。デスクトップ版の内蔵プラグインで Calibre のライブラリもそのまま取り込めます。"
      faqs={FAQS}
    >
      <h2>ビューアだけでなく、書庫管理ツールとして</h2>
      <p>
        1 冊ずつでもフォルダーごとでも取り込めます。タイトル、著者とソート名、シリーズと巻数、出版社、刊行日、言語、ISBN
        などの識別子、あらすじまでファイル内のメタデータを読み込みます（Calibre が EPUB
        に書き込んだシリーズや著者ソート情報にも対応）。編集した値はローカルに保持され、いつでもファイル元の値に戻せます。
      </p>
      <ul>
        <li>
          <strong>タグと評価：</strong>多言語タグの一括改名・統合と、0.5 刻みの星評価に対応。
        </li>
        <li>
          <strong>一括編集：</strong>複数冊を選択し、著者・シリーズ・出版社・言語・タグ・評価をまとめて更新。
        </li>
        <li>
          <strong>コレクションと並び替え：</strong>コレクションで整理し、著者ソート名・タイトル・追加日・進捗でソート。
        </li>
        <li>
          <strong>表紙と書誌補完：</strong>任意の表紙画像を設定でき、内蔵の Open Library
          プラグインで書誌や表紙を補完可能。
        </li>
        <li>
          <strong>重複検出：</strong>すでに棚にある同一ファイルを判別し、二重登録を防ぎます。
        </li>
      </ul>

      <h2>Calibre と ReadAware の比較</h2>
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
              <td>メタデータ・タグ・シリーズ・評価</td>
              <td>対応</td>
              <td>対応</td>
            </tr>
            <tr>
              <td>一括編集</td>
              <td>対応</td>
              <td>対応</td>
            </tr>
            <tr>
              <td>本を探す</td>
              <td>検索構文・仮想ライブラリ</td>
              <td>コレクション・並び替え・自然言語での AI アシスタント検索</td>
            </tr>
            <tr>
              <td>読書体験</td>
              <td>別ウィンドウのビューア</td>
              <td>アプリの中心：ハイライト・メモ・進捗・読書メモリ</td>
            </tr>
            <tr>
              <td>形式変換</td>
              <td>対応</td>
              <td>不要：原ファイルをそのまま開く</td>
            </tr>
            <tr>
              <td>端末間同期</td>
              <td>コンテンツサーバー・端末送信</td>
              <td>エンドツーエンド暗号化同期（ReadAware リレーまたは独自 WebDAV）</td>
            </tr>
            <tr>
              <td>ライセンス</td>
              <td>GPL-3.0</td>
              <td>AGPL-3.0</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2>Calibre ライブラリや他アプリのハイライトをそのまま移行</h2>
      <p>
        デスクトップ版内蔵の <strong>Calibre Import</strong> プラグインは、Calibre のライブラリフォルダーにある{" "}
        <code>metadata.db</code> を直接読み取ります。Calibre
        のインストールや起動は不要で、元のフォルダーも一切書き換えません。さらに Kindle（
        <code>My Clippings.txt</code>）、KOReader（<code>.sdr</code> サイドカー）、Kobo（
        <code>KoboReader.sqlite</code>）からのハイライト・メモ取り込みにも対応しています。
      </p>

      <div className="my-10">
        <Plate
          base="library"
          locale="ja"
          alt="ReadAware のライブラリ。『源氏物語』『羅生門』『みだれ髪』などの表紙が並ぶグリッド。"
          caption="デスクトップ版 ReadAware の書庫。"
        />
      </div>

      <h2>ReadAware が意図的にやらないこと</h2>
      <ul>
        <li>
          <strong>形式変換：</strong>EPUB・MOBI・AZW3・FB2・PDF・DOCX・ODT・RTF・Markdown・CBZ/CBR/CB7/CBT
          をそのまま開けるため変換機能は置きません。
        </li>
        <li>
          <strong>複数ライブラリと同一書籍の複数形式管理：</strong>1 つの本棚、1 冊 1 ファイルに絞っています。
        </li>
        <li>
          <strong>端末送信・コンテンツサーバー：</strong>端末間はエンドツーエンド暗号化同期（リレーまたは
          WebDAV）で共有します。
        </li>
        <li>
          <strong>DRM 解除：</strong>DRM フリーのファイルのみ読み込み、保護されたファイルは非対応として明示します。
        </li>
      </ul>
      <p>
        あわせて <Link to="/ja/epub-reader-for-windows/">Windows 版</Link>・
        <Link to="/ja/epub-reader-for-android/">Android 版</Link>・<Link to="/ja/ai-ebook-reader/">AI 読書メモリ</Link>
        もご覧ください。
      </p>
    </TopicPage>
  ),
});

const FAQS: TopicFaq[] = [
  {
    question: "取り込みのために Calibre をインストールしておく必要はありますか？",
    answer:
      "いいえ。Calibre Import プラグインがフォルダー内の metadata.db を直接読み取るため、Calibre のインストールも起動も不要です。元フォルダーを変更することもありません。",
  },
  {
    question: "1 冊に複数形式がある場合はどうなりますか？",
    answer:
      "ReadAware は 1 冊につき 1 ファイルを保持します。たとえば EPUB と MOBI がある場合は EPUB など最適な形式を選び、スキップした形式も一覧表示します。",
  },
  {
    question: "取り込み後も Calibre を併用できますか？",
    answer: "はい。元の Calibre ライブラリはそのまま残り、再実行すれば前回以降に追加された本だけを取り込めます。",
  },
  {
    question: "ReadAware は無料ですか？",
    answer:
      "書庫管理・読書・ハイライト・メモ・プラグイン・WebDAV 同期はすべて無料で AGPL-3.0 オープンソースです。無料アカウントでも暗号化リレーでメモと進捗を無制限に同期でき、本のファイルは 50 MB まで。有料プランで容量拡張や内蔵 AI を追加できます。",
  },
];
