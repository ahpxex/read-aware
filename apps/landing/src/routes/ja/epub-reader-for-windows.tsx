import { createFileRoute, Link } from "@tanstack/react-router";
import { Plate } from "@/components/Plate";
import { TopicPage, type TopicFaq } from "@/components/TopicPage";
import { RELEASES_URL } from "@/lib/releases";

export const Route = createFileRoute("/ja/epub-reader-for-windows")({
  head: () => ({
    meta: [
      { title: "Windows 向け無料 EPUB リーダー：PDF・漫画対応 — ReadAware" },
      {
        name: "description",
        content:
          "Windows で EPUB・MOBI・AZW3・PDF・DOCX・CBZ/CBR を変換なしでオフライン読書。x64 インストーラー・MSI・ポータブル版、SmartScreen 注意点、暗号化同期を紹介。",
      },
    ],
  }),
  component: () => (
    <TopicPage
      locale="ja"
      platform="windows"
      title="Windows 向け無料 EPUB リーダー"
      lead="ReadAware は、手元の電子書籍をそのまま静かに開ける無料・オープンソースのデスクトップリーダーです。ハイライトやメモはローカルに残り、必要に応じて AI 読書メモリと暗号化同期を追加できます。"
      faqs={FAQS}
    >
      <h2>電子書籍・文書・漫画をひとつの棚で</h2>
      <p>
        DRM フリーの EPUB、MOBI、AZW3、FB2、PDF、DOCX、ODT、RTF、Markdown、TXT、HTML、さらに CBZ・CBR・CB7・CBT
        コミックアーカイブを形式変換なしで直接開けます。リフロー書籍はフォント・行間・余白を自在に調整でき、PDF
        や漫画は元のレイアウトを維持します。
      </p>
      <div className="my-8">
        <Plate
          base="reader"
          locale="ja"
          alt="ReadAware のリーダーで開いた三島由紀夫『仮面の告白』の一節。一文に焦点が当たり、残りの文章は後ろに引く。"
          caption="デスクトップ版 ReadAware の実際の読書画面。"
        />
      </div>
      <h2>インストーラー・MSI・ポータブル ZIP の選び方</h2>
      <p>
        通常の導入には x64 EXE、Windows Installer で管理したい場合は
        MSI、インストールせず展開して使いたい場合はポータブル ZIP を選べます。いずれも
        <a href={RELEASES_URL}>公式 GitHub Release</a>から配布されており、手順は
        <Link to="/ja/docs/install/">インストールガイド</Link>にまとめています。
      </p>
      <h2>Windows SmartScreen について</h2>
      <p>
        現在 Windows ビルドはコード署名されていないため、初回起動時に SmartScreen
        の警告が表示される場合があります。必ず公式リリースからのみダウンロードし、発行元を確認してください。なお macOS
        ビルドは Apple の署名と公証を取得済みです。
      </p>
      <h2>オフラインで完結、必要なときだけ同期と AI を追加</h2>
      <p>
        アカウント不要で読書と注釈を始められます。エンドツーエンド暗号化同期を使えば
        <Link to="/ja/epub-reader-for-android/">Android 版</Link>や macOS・Linux・iOS ベータ版と同期可能。ReadAware
        リレー（無料でもメモと進捗は無制限、本のファイルは 50 MB まで）に加え、WebDAV 同期プラグインで Nextcloud
        などの独自 WebDAV サーバーもアカウント不要で使えます。詳細は<Link to="/ja/pricing/">料金プラン</Link>と
        <Link to="/ja/privacy/">プライバシーポリシー</Link>をご確認ください。
      </p>
    </TopicPage>
  ),
});

const FAQS: TopicFaq[] = [
  {
    question: "Kindle 形式（MOBI・AZW3）は開けますか？",
    answer:
      "はい。DRM フリーの MOBI と AZW3 を変換なしで直接開けます。DRM 解除機能はなく、保護された書籍は非対応と表示されます。",
  },
  {
    question: "Windows ARM64 向けのネイティブ版はありますか？",
    answer: "現在の Windows 公式配布パッケージは x64 のみで、ネイティブ ARM64 インストーラーは提供していません。",
  },
  {
    question: "AI を使わずに完全オフラインで読めますか？",
    answer: "はい。取り込み・読書・全文検索・ハイライト・メモはすべてオフラインで動作します。",
  },
];
