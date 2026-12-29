import { createFileRoute, Link } from "@tanstack/react-router";
import { Plate } from "../components/Plate";
import { TopicPage, type TopicFaq } from "../components/TopicPage";
import { REPO_URL } from "../lib/releases";

export const Route = createFileRoute("/open-source-ebook-reader")({
  head: () => ({
    meta: [
      { title: "Open-Source Ebook Reader for Desktop & Android — ReadAware" },
      {
        name: "description",
        content:
          "Free AGPL-3.0 ebook reader for Windows, macOS, Linux, and Android. Read EPUB, PDF, MOBI, and comics offline with local highlights, AI memory, and E2E sync.",
      },
    ],
  }),
  component: () => (
    <TopicPage
      title="An open-source ebook reader that remembers what you read"
      lead="ReadAware is a free, open-source ebook reader for Windows, macOS, Linux, and Android — AGPL-3.0, local-first, with an assistant that answers from your own books, highlights, and notes."
      faqs={FAQS}
    >
      <h2>Why open source matters in a reading app</h2>
      <p>
        A library is one of the more intimate datasets a person has: what you read, what you underline, what you ask
        about a difficult passage at 1&nbsp;a.m. An app that watches you read should be one you can watch back.
        ReadAware's source is public on{" "}
        <a href={REPO_URL} target="_blank" rel="noopener noreferrer">
          GitHub
        </a>{" "}
        under the AGPL-3.0 license — you can read exactly what the app does with your data, build it yourself, and the
        license keeps every derivative just as open.
      </p>

      <h2>Every format, one reader</h2>
      <p>
        EPUB, MOBI, AZW3, FB2, PDF, DOCX, ODT, RTF, Markdown, TXT, HTML, and comic archives (CBZ, CBR, CB7, CBT) open in
        the same reader, with the same selection, highlights, and reading progress. Nothing is converted and nothing is
        uploaded: the file you import is the file you keep, and your annotations stay attached to the original text.
        ReadAware reads DRM-free files; DRM-protected books are surfaced as unsupported rather than half-working. Coming
        from Calibre or KOReader? See how ReadAware works as a{" "}
        <Link to="/calibre-alternative/">modern Calibre alternative</Link> or{" "}
        <Link to="/koreader-alternative/">KOReader companion and desktop alternative</Link>.
      </p>

      <h2>Local-first, encrypted sync — relay or your own WebDAV</h2>
      <p>
        Everything — your books, highlights, notes, and the memory the app builds from them — lives in a local SQLite
        database on your device. Import, read, annotate, and search all work offline with no sign-up. When you want your
        library on multiple devices, end-to-end encrypted sync works through either the ReadAware relay (free: unlimited
        notes and progress plus 50 MB of book files; paid plans expand storage) or your own WebDAV server (Nextcloud,
        Jianguoyun, or any standard WebDAV host) using the WebDAV Sync plugin, with no ReadAware account required.
      </p>

      <h2>How ReadAware compares with other open-source readers</h2>
      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th>Reader</th>
              <th>Best suited for</th>
              <th>Sync &amp; self-hosting</th>
              <th>AI &amp; extensions</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <strong>ReadAware</strong>
              </td>
              <td>Desktop, Android, iOS beta; calm reading + library + memory</td>
              <td>E2E encrypted ReadAware relay or self-hosted WebDAV plugin</td>
              <td>Built-in reading memory (BYOK or plan) + sandboxed agent plugins</td>
            </tr>
            <tr>
              <td>Calibre</td>
              <td>Power library database, format conversion, USB device push</td>
              <td>Content server, send to device</td>
              <td>Python plugin ecosystem; separate viewer window</td>
            </tr>
            <tr>
              <td>KOReader</td>
              <td>Dedicated E-Ink hardware (Kindle, Kobo, PocketBook)</td>
              <td>OPDS, progress sync server, WebDAV</td>
              <td>Lua plugins; focused on deep E-Ink layout control</td>
            </tr>
            <tr>
              <td>Readest</td>
              <td>Cross-platform + web reading, parallel translation, TTS</td>
              <td>Built-in cloud sync</td>
              <td>Translation and TTS workflows; no local-first memory agent</td>
            </tr>
            <tr>
              <td>Koodo Reader</td>
              <td>Multi-format desktop &amp; web reader (Electron)</td>
              <td>WebDAV, S3, Dropbox, OneDrive</td>
              <td>Core sync/backup features vary across open/commercial tiers</td>
            </tr>
            <tr>
              <td>Foliate</td>
              <td>Minimalist native GTK reader for Linux desktops</td>
              <td>Local files only</td>
              <td>Clean single-desktop reading without sync or AI</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2>An AI assistant on your own key</h2>
      <p>
        The built-in assistant answers questions about a passage, a book, or your whole shelf — from your own reading,
        not a generic summary. It runs on an API key you bring, so requests go straight from your machine to the
        provider you chose, with no ReadAware server in the middle. Read more on how the{" "}
        <Link to="/ai-ebook-reader/">AI ebook reader and reading memory</Link> work. Optional paid plans add built-in AI
        and expanded relay storage; the reader itself is free and complete.
      </p>

      <div className="my-10">
        <Plate
          base="library"
          locale="en"
          alt="The ReadAware library — a grid of book covers, from Pride and Prejudice and Ulysses to Leaves of Grass."
          caption="Your library — every format in one place, on your device."
        />
      </div>

      <h2>Extensible from the inside</h2>
      <p>
        Sandboxed plugins from the built-in marketplace add read-aloud voices, dictionaries, reading themes, and feeds
        that read like books — and a plugin can hand the assistant a new tool it simply starts using. The plugin system
        is part of the same open codebase, with a <Link to="/docs/plugins/">documented public API</Link>.
      </p>
    </TopicPage>
  ),
});

const FAQS: TopicFaq[] = [
  {
    question: "Is ReadAware really free?",
    answer:
      "Yes. The app is free and complete — reading, highlights, notes, plugins, and the assistant with your own API key. Free accounts sync notes, highlights, and progress with no practical limit, plus 50 MB of book files. Paid plans expand storage and can include built-in AI; BYOK provider charges are separate, but nothing about reading is behind them.",
  },
  {
    question: "What license is the code under?",
    answer:
      "AGPL-3.0. The full source is on GitHub, and the license guarantees that any derivative of ReadAware must stay open source too.",
  },
  {
    question: "Does it work offline?",
    answer:
      "Yes. ReadAware is local-first: books, annotations, and memory live in a local database, and importing, reading, annotating, and searching never touch a network. The network is only used for optional sync and for the AI assistant.",
  },
  {
    question: "Does it read DRM-protected books?",
    answer:
      "No. ReadAware reads DRM-free files and tells you clearly when a file is DRM-protected instead of failing halfway. Books you own without DRM — EPUB, MOBI, AZW3, FB2, PDF, and comic archives — open directly.",
  },
  {
    question: "Can I sync without using ReadAware's servers?",
    answer:
      "Yes. Install the WebDAV Sync plugin from the built-in marketplace to sync your end-to-end encrypted library through Nextcloud, Jianguoyun, or any standard WebDAV server — free and with no ReadAware account required.",
  },
  {
    question: "Can ReadAware replace Calibre?",
    answer:
      "For a DRM-free library, yes. ReadAware manages metadata, tags, series, ratings, and batch edits like Calibre, reads the original files without conversion, and its built-in Calibre Import plugin brings an existing Calibre library across. It does not convert formats, keep several libraries, or send books to devices.",
  },
];
