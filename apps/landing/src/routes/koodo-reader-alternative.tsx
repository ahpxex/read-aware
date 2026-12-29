import { createFileRoute, Link } from "@tanstack/react-router";
import { Plate } from "../components/Plate";
import { TopicPage, type TopicFaq } from "../components/TopicPage";

export const Route = createFileRoute("/koodo-reader-alternative")({
  head: () => ({
    meta: [
      { title: "Open-Source Koodo Reader Alternative (Tauri) — ReadAware" },
      {
        name: "description",
        content:
          "Looking for a lightweight Koodo Reader alternative? ReadAware is AGPL-3.0, built on Tauri 2 + Rust, with free E2E encrypted WebDAV sync, 15 formats, and AI reading memory.",
      },
    ],
  }),
  component: () => (
    <TopicPage
      title="A lightweight, fully open-source Koodo Reader alternative"
      lead="ReadAware is a free, open-source (AGPL-3.0) ebook reader built with Tauri 2 and Rust for macOS, Windows, Linux, Android, and iOS beta — keeping self-hosted WebDAV sync, multi-format reading, and BYOK AI free with no desktop feature paywalls."
      faqs={FAQS}
    >
      <h2>Built on Tauri 2 + Rust, not Electron</h2>
      <p>
        Koodo Reader popularized clean cross-platform EPUB reading on desktop, but its Electron runtime carries a
        heavier memory footprint and several sync and AI features sit behind paid tiers. ReadAware uses a native Rust
        store (SQLite + full-text search) inside Tauri 2, opens original files directly without converting them, and
        stays fast even with large multi-format shelves.
      </p>

      <div className="my-10">
        <Plate
          base="reader"
          locale="en"
          alt="A page of Ulysses in the ReadAware reader, one sentence held in focus while the rest of the page recedes."
          caption="Calm typography, sentence-by-sentence focus mode, and persistent annotations."
        />
      </div>

      <h2>Koodo Reader and ReadAware side by side</h2>
      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th />
              <th>Koodo Reader</th>
              <th>ReadAware</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Desktop runtime</td>
              <td>Electron (plus web app)</td>
              <td>Tauri 2 + Rust local SQLite store</td>
            </tr>
            <tr>
              <td>License</td>
              <td>AGPL-3.0 (core) with commercial sync/AI tiers</td>
              <td>AGPL-3.0 — all reader features, plugins &amp; WebDAV sync free</td>
            </tr>
            <tr>
              <td>Self-hosted WebDAV sync</td>
              <td>Supported (varies by edition/plan)</td>
              <td>Free first-party WebDAV Sync plugin, E2E encrypted, no account needed</td>
            </tr>
            <tr>
              <td>Managed sync</td>
              <td>Koodo Cloud</td>
              <td>
                ReadAware E2E encrypted relay (free: unlimited notes and progress, 50 MB of book files; paid storage
                expansion)
              </td>
            </tr>
            <tr>
              <td>Formats (DRM-free)</td>
              <td>EPUB, PDF, MOBI, AZW3, FB2, CBR/CBZ, TXT, DOCX, MD, etc.</td>
              <td>EPUB, MOBI, AZW3, FB2, PDF, DOCX, ODT, RTF, Markdown, TXT, HTML, CBZ/CBR/CB7/CBT</td>
            </tr>
            <tr>
              <td>AI features</td>
              <td>Built-in AI translation &amp; chat options</td>
              <td>Persistent cross-book reading memory, BYOK free or optional Pro/Max plan</td>
            </tr>
            <tr>
              <td>Migrations</td>
              <td>Direct file import</td>
              <td>Direct file import + Calibre library, Kindle, KOReader &amp; Kobo highlight import</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2>End-to-end encrypted WebDAV sync — genuinely free</h2>
      <p>
        If you already keep your files on Nextcloud, Jianguoyun, or another WebDAV host, install the{" "}
        <strong>WebDAV Sync</strong> plugin from ReadAware’s marketplace. Your books, highlights, notes, reading
        progress, and AI memory are encrypted on your device with your passphrase before upload — the WebDAV server only
        stores ciphertext, and you do not need a ReadAware account or subscription. Prefer managed sync? Free ReadAware
        accounts also sync notes and progress through the encrypted relay with no practical limit, plus 50 MB of book
        files.
      </p>

      <h2>More than a viewer: memory, plugins, and library tools</h2>
      <p>
        ReadAware combines shelf management (tags, series, half-star ratings, batch editing, Open Library cover lookup,
        and <Link to="/calibre-alternative/">Calibre library import</Link>) with an{" "}
        <Link to="/ai-ebook-reader/">AI assistant that remembers what you read</Link> across books. Sandboxed plugins
        add dictionaries, TTS voices, editorial themes, and RSS feeds. When you want a pure web app in a browser tab,
        Koodo Reader still offers that; when you want a native, offline-first desktop and mobile app, ReadAware is built
        for that job.
      </p>
    </TopicPage>
  ),
});

const FAQS: TopicFaq[] = [
  {
    question: "Does ReadAware charge for WebDAV sync?",
    answer:
      "No. The first-party WebDAV Sync plugin is free, open source, and requires no ReadAware account. Your library is end-to-end encrypted before it reaches your WebDAV server.",
  },
  {
    question: "Does ReadAware have a web version like Koodo Reader?",
    answer:
      "No. ReadAware is a local-first native app for macOS, Windows, Linux, Android, and iOS (TestFlight beta) so your books and database stay on your device and work offline.",
  },
  {
    question: "Can ReadAware read the same formats as Koodo Reader?",
    answer:
      "ReadAware opens DRM-free EPUB, MOBI, AZW3, FB2, PDF, DOCX, ODT, RTF, Markdown, TXT, HTML, and CBZ, CBR, CB7, and CBT comic archives directly without conversion.",
  },
  {
    question: "How is AI priced compared with Koodo Reader?",
    answer:
      "Bringing your own API key (BYOK) has zero ReadAware subscription fee on any plan (your model provider bills API usage separately). Optional Pro and Max plans include bundled AI credits and expanded encrypted relay sync.",
  },
];
