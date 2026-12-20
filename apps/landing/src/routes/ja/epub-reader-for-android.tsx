import { createFileRoute, Link } from "@tanstack/react-router";
import { AndroidReaderPlate } from "../../components/AndroidReaderPlate";
import { TopicPage, type TopicFaq } from "../../components/TopicPage";
import { RELEASES_URL } from "../../lib/releases";

export const Route = createFileRoute("/ja/epub-reader-for-android")({
  head: () => ({
    meta: [
      { title: "Android 向け EPUB リーダー：オフライン読書と暗号化同期 — ReadAware" },
      {
        name: "description",
        content:
          "無料・オープンソースの Android 用 EPUB・MOBI・PDF・漫画リーダー。公式署名済み ARM64 APK をダウンロードし、PC とエンドツーエンド暗号化同期（リレー・WebDAV）で読書を継続。",
      },
    ],
  }),
  component: () => (
    <TopicPage
      locale="ja"
      platform="android"
      title="Android 向け ReadAware EPUB リーダー"
      lead="自分の電子書籍をスマートフォンで静かに読む。無料・オープンソース・アカウント不要でオフライン読書でき、必要なときは本・ハイライト・進捗を PC とエンドツーエンド暗号化同期できます。"
      faqs={FAQS}
    >
      <h2>書店アプリではなく、手元の本のためのリーダー</h2>
      <p>
        DRM フリーの EPUB、MOBI、AZW3、FB2、PDF、DOCX、ODT、RTF、Markdown、TXT、HTML、そして CBZ・CBR・CB7・CBT
        コミックアーカイブをそのまま開けます。広告もアカウント登録も不要で、ライブラリと注釈は端末に保存されます。
      </p>
      <AndroidReaderPlate locale="ja" />
      <h2>対応端末と APK のインストール</h2>
      <p>
        公式 APK は Android 7.0（API 24）以降の 64 ビット ARM（ARM64）端末向けです（32 ビット ARM および x86
        版はありません）。古い端末では Android System WebView の更新も必要です。
        <a href={RELEASES_URL}>公式 GitHub Release</a>から署名済み APK をダウンロードしてください。手順の詳細は
        <Link to="/ja/docs/install/">インストールガイド</Link>にあります。
      </p>
      <h2>PC で閉じたページからスマホで続ける</h2>
      <p>
        任意のエンドツーエンド暗号化同期で、書籍・ハイライト・メモ・読書位置・AI 読書メモリを
        <Link to="/ja/epub-reader-for-windows/">Windows</Link>・macOS・Linux と共有できます。ReadAware リレー（無料 50
        MB、有料プランで拡張）に加え、WebDAV 同期プラグインを使えば Nextcloud などの独自 WebDAV
        サーバーでもアカウントなしで同期できます。
      </p>
      <h2>ローカル読書とリモート AI は明確に分離</h2>
      <p>
        オフライン読書にサブスクリプションは不要です。AI 機能はオンラインで動作し、自分の API キー（ReadAware の AI
        購読料なし）または内蔵 AI 付きプランを選べます。詳しくは<Link to="/ja/pricing/">料金プラン</Link>と
        <Link to="/ja/privacy/">プライバシーポリシー</Link>をご覧ください。
      </p>
    </TopicPage>
  ),
});

const FAQS: TopicFaq[] = [
  {
    question: "Google Play ストアで配信されていますか？",
    answer:
      "現在はまだ Google Play では配信しておらず、公式 GitHub Release から署名済み APK を提供しています。本ページのダウンロードボタンから最新安定版を入手できます。",
  },
  {
    question: "オフライン読書と同期は無料ですか？",
    answer:
      "オフライン読書・ハイライト・メモ・独自 WebDAV 同期は無料です。ReadAware リレーの無料アカウントでもメモと進捗は無制限に暗号化同期でき、本のファイルは 50 MB まで。大容量の本のファイル同期と内蔵 AI は有料プランで提供しています。",
  },
  {
    question: "どの Android 端末で動きますか？",
    answer:
      "Android 7.0（API 24）以降の ARM64 端末が必要です。あわせて Android System WebView を最新に保つことを推奨します。",
  },
];
