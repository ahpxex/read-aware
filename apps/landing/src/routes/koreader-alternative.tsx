import { createFileRoute, Link } from "@tanstack/react-router";
import { Plate } from "../components/Plate";
import { TopicPage, type TopicFaq } from "../components/TopicPage";

export const Route = createFileRoute("/koreader-alternative")({
  head: () => ({
    meta: [
      { title: "A Calm KOReader Alternative for Desktop & Mobile — ReadAware" },
      {
        name: "description",
        content:
          "Free, open-source ebook reader for desktop and mobile with a clean bookshelf, E2E encrypted WebDAV or relay sync, AI memory, and built-in KOReader .sdr highlight import.",
      },
    ],
  }),
  component: () => (
    <TopicPage
      title="A simpler bookshelf alongside — or instead of — KOReader"
      lead="KOReader is unmatched on dedicated E-Ink devices, but its file-browser UI and desktop story leave many readers looking for something calmer. ReadAware is a free, open-source reader for macOS, Windows, Linux, Android, and iOS beta — with built-in KOReader highlight import."
      faqs={FAQS}
    >
      <h2>A visual library instead of a folder tree</h2>
      <p>
        KOReader’s strength is deep per-page control on E-Ink screens, which comes with dense menus and folder-based
        navigation. ReadAware puts a quiet visual bookshelf first: covers, authors, series, tags, half-star ratings,
        collections, and instant full-text search across every book, without installing custom UI patches or bookshelf
        plugins just to browse your library.
      </p>

      <div className="my-10">
        <Plate
          base="library"
          locale="en"
          alt="The ReadAware library — a grid of book covers, from Pride and Prejudice and Ulysses to Leaves of Grass."
          caption="A visual bookshelf with metadata, series, tags, and ratings built in."
        />
      </div>

      <h2>Bring your KOReader highlights right across</h2>
      <p>
        You do not have to abandon years of marginalia. ReadAware reads KOReader’s per-book sidecar files (
        <code>&lt;book&gt;.sdr/metadata.&lt;ext&gt;.lua</code>) directly — supporting both KOReader’s modern{" "}
        <code>annotations</code> list and older <code>highlight</code> / <code>bookmarks</code> tables. Highlight colors
        and timestamps are preserved, and each highlight is placed only where its passage can be matched reliably in the
        book. You can also import highlights from Kindle (<code>My Clippings.txt</code>) and Kobo (
        <code>KoboReader.sqlite</code>), or bring a whole library from <Link to="/calibre-alternative/">Calibre</Link>.
      </p>

      <h2>KOReader and ReadAware side by side</h2>
      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th />
              <th>KOReader</th>
              <th>ReadAware</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Primary platforms</td>
              <td>E-Ink (Kindle, Kobo, PocketBook), Android, Linux</td>
              <td>macOS, Windows, Linux, Android, iOS (TestFlight beta)</td>
            </tr>
            <tr>
              <td>Library &amp; bookshelf UI</td>
              <td>File browser first; plugins for covers/bookshelf</td>
              <td>Built-in visual shelf, tags, series, ratings, batch edits</td>
            </tr>
            <tr>
              <td>Formats (DRM-free)</td>
              <td>EPUB, PDF, DjVu, MOBI, FB2, CBZ, CHM, etc.</td>
              <td>EPUB, MOBI, AZW3, FB2, PDF, DOCX, ODT, RTF, Markdown, CBZ/CBR/CB7/CBT</td>
            </tr>
            <tr>
              <td>Sync</td>
              <td>Progress sync server, OPDS, WebDAV</td>
              <td>Full E2E encrypted sync (books, highlights, notes, progress) via relay or WebDAV</td>
            </tr>
            <tr>
              <td>AI reading memory</td>
              <td>Third-party plugins</td>
              <td>Built-in context-aware reading memory (BYOK or optional plan)</td>
            </tr>
            <tr>
              <td>License</td>
              <td>AGPL-3.0</td>
              <td>AGPL-3.0</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2>End-to-end encrypted sync — including your own WebDAV</h2>
      <p>
        Syncing only reading percentages is rarely enough when you move between a phone and a laptop. ReadAware syncs
        your books, highlights, notes, reading position, and AI memory with end-to-end encryption — through either the
        ReadAware relay (free: unlimited notes and progress, 50 MB of book files) or your own WebDAV server (Nextcloud,
        Jianguoyun, etc.) via the WebDAV Sync plugin with no ReadAware account required.
      </p>

      <h2>Where KOReader still wins</h2>
      <p>
        If you read primarily on a jailbroken Kindle, a Kobo, or a PocketBook E-Ink reader, or if you rely on DjVu files
        and KOReader’s granular PDF reflow/crop controls, keep KOReader on that device. Many readers use KOReader on
        E-Ink and ReadAware on <Link to="/epub-reader-for-windows/">Windows</Link>, macOS, Linux, and{" "}
        <Link to="/epub-reader-for-android/">Android</Link>, importing their KOReader sidecar highlights whenever they
        want their notes searchable and connected in one place.
      </p>
    </TopicPage>
  ),
});

const FAQS: TopicFaq[] = [
  {
    question: "Can ReadAware import highlights from KOReader?",
    answer:
      "Yes. ReadAware reads KOReader’s .sdr sidecar Lua files (metadata.<ext>.lua) directly, preserving highlight colors, notes, and timestamps, and placing each highlight only where the passage matches reliably.",
  },
  {
    question: "Does ReadAware run on Kindle or Kobo E-Ink devices?",
    answer:
      "No. ReadAware runs on macOS, Windows, Linux, Android (including Android-based E-Ink tablets with ARM64 and Android 7.0+), and iOS via TestFlight beta. For native Kindle or Kobo firmware, KOReader remains the right tool.",
  },
  {
    question: "Does ReadAware support WebDAV sync like KOReader?",
    answer:
      "Yes. Install the WebDAV Sync plugin to sync your full library, annotations, reading progress, and memory end-to-end encrypted through your own WebDAV server, with no ReadAware account needed.",
  },
  {
    question: "Is ReadAware open source?",
    answer:
      "Yes, under AGPL-3.0 — the same copyleft license KOReader uses. The reader, library, plugins, WebDAV sync, and BYOK AI are all free.",
  },
];
