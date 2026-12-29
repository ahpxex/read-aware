import { createFileRoute, Link } from "@tanstack/react-router";
import { Plate } from "@/components/Plate";
import { TopicPage, type TopicFaq } from "@/components/TopicPage";

export const Route = createFileRoute("/ja/ai-ebook-reader")({
  head: () => ({
    meta: [
      { title: "ReadAware AI 電子書籍リーダー：ローカル優先と持続する読書メモリ" },
      {
        name: "description",
        content:
          "Windows・macOS・Linux・Android 対応の無料オープンソース AI 電子書籍リーダー。ローカル書庫から本をまたいだ読書メモリを構築し、自分の API キー（BYOK）で追加課金なしに利用可能。",
      },
    ],
  }),
  component: () => (
    <TopicPage
      locale="ja"
      title="読んだ本を覚えている AI 電子書籍リーダー"
      lead="一般的な AI 読書ツールはファイルをアップロードするだけの単発チャットに留まります。ReadAware はローカル優先の無料オープンソース電子書籍リーダー。書籍やメモは端末に保ちつつ、AI が棚全体の読書から持続するメモリを育てます。"
      faqs={FAQS}
    >
      <h2>チャット履歴ではなく、本をまたぐ読書メモリ</h2>
      <p>
        Web チャットに本をアップロードしても、タブを閉じれば文脈は途切れます。ReadAware
        はハイライト、メモ、質問、読書進捗をローカルの SQLite
        に構造化されたメモリとして蓄積し、全文検索と関連度に基づいて必要な文脈だけを取り出します。難解な一節の背景、十章前の登場人物、棚の複数冊にまたがるテーマも、自分の読書記録から引き出せます。
      </p>

      <div className="my-10">
        <Plate
          base="memory"
          locale="ja"
          alt="ReadAware のアシスタントが棚と最近の読書を見渡し、そこを貫く一本の糸を言い当てる。"
          caption="アシスタントはあなた自身の棚、ハイライト、読書履歴から答えます。"
        />
      </div>

      <h2>まずは静かな電子書籍リーダー、AI は必要なときだけ</h2>
      <p>
        AI が読書画面の邪魔をすることはありません。DRM フリーの
        EPUB、MOBI、AZW3、FB2、PDF、DOCX、ODT、RTF、Markdown、TXT、HTML、そしてコミックアーカイブ（CBZ・CBR・CB7・CBT）を変換なしで直読できます。一文ずつ集中して読むモード、タグ・シリーズ・星評価・一括編集、
        <Link to="/ja/calibre-alternative/">Calibre ライブラリ取り込み</Link>や Kindle・KOReader・Kobo
        からのハイライト移行にも対応。AI を使わなくても、リーダーと蔵書管理は完全に機能します。
      </p>

      <h2>他の AI 読書ツールとの比較</h2>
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
              <td>中心となる体験</td>
              <td>ローカル優先のデスクトップ＆モバイル電子書籍リーダー</td>
              <td>ファイルアップロード型のクラウド Web ワークスペース</td>
              <td>クラウド型あとで読む＆ニュースレターアプリ</td>
            </tr>
            <tr>
              <td>原ファイルとオフライン読書</td>
              <td>端末に保存され、完全にオフラインで読める</td>
              <td>クラウドへのアップロードと通信が必要</td>
              <td>クラウド書庫＋オフラインキャッシュ</td>
            </tr>
            <tr>
              <td>本をまたぐ記憶</td>
              <td>ローカル持続メモリ＋SQLite 全文検索で棚全体を横断</td>
              <td>ノートブックや単一文書ごとに独立</td>
              <td>ハイライト復習と単発プロンプト中心</td>
            </tr>
            <tr>
              <td>自分の API キー（BYOK）</td>
              <td>対応（全プランで ReadAware の AI 購読料なし）</td>
              <td>非対応</td>
              <td>非対応</td>
            </tr>
            <tr>
              <td>ライセンス</td>
              <td>オープンソース（AGPL-3.0）</td>
              <td>プロプライエタリ</td>
              <td>プロプライエタリ</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2>プライバシー境界：ローカル保存とリモート AI 推論の違い</h2>
      <p>
        書庫、ハイライト、メモ、メモリは端末内のデータベースに保存されます。端末間の同期は ReadAware リレー（無料 50
        MB）または WebDAV 同期プラグイン（Nextcloud
        など、無料・アカウント不要）でエンドツーエンド暗号化されます。一方、AI
        へ質問した際は、関連する一節と文脈が選択したリモートモデルプロバイダーへ HTTPS 送信されます。自分の API
        キーを使えば ReadAware を経由せず直接通信でき、Pro・Max の内蔵 AI
        もリクエスト内容を記録・保存せずトークン数のみ計測します。詳細は<Link to="/ja/pricing/">料金プラン</Link>と
        <Link to="/ja/privacy/">プライバシーポリシー</Link>をご覧ください。
      </p>
    </TopicPage>
  ),
});

const FAQS: TopicFaq[] = [
  {
    question: "AI 機能を使うには ReadAware への課金が必要ですか？",
    answer:
      "いいえ。どのプランでも自分の API キー（BYOK）を使え、ReadAware 側の AI 購読料はかかりません（モデルプロバイダーの API 利用料は別途発生します）。キー管理を省きたい場合は内蔵 AI 付きの Pro / Max プランを選べます。",
  },
  {
    question: "AI の推論はオフラインで動きますか？",
    answer:
      "いいえ。読書・検索・ハイライト・メモは完全にオフラインで動作しますが、AI アシスタントへの質問時は関連する文章と文脈をリモートのモデルプロバイダーへ送信します。",
  },
  {
    question: "本棚のすべてのファイルが AI にアップロードされますか？",
    answer: "いいえ。書籍と読書メモリは端末の SQLite に保存され、質問ごとに関連する文脈だけを抽出して送信します。",
  },
  {
    question: "AI を使わずに普通のリーダーとして使えますか？",
    answer:
      "はい。API キーを設定せずアカウントも作らずに、無料・オープンソースのオフライン電子書籍リーダーおよび書庫管理アプリとして利用できます。",
  },
];
