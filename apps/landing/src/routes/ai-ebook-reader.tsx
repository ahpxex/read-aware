import { createFileRoute, Link } from "@tanstack/react-router";
import { Plate } from "../components/Plate";
import { TopicPage, type TopicFaq } from "../components/TopicPage";

export const Route = createFileRoute("/ai-ebook-reader")({
  head: () => ({
    meta: [
      { title: "AI Ebook Reader With Reading Memory & BYOK — ReadAware" },
      {
        name: "description",
        content:
          "Free, open-source AI ebook reader for macOS, Windows, Linux, and Android. Persistent reading memory across EPUB and PDF, BYOK with no AI fee, and local-first storage.",
      },
    ],
  }),
  component: () => (
    <TopicPage
      title="An AI ebook reader that remembers what you read"
      lead="Most AI reading tools treat every book as a fresh file upload to a chatbot. ReadAware is a local-first ebook reader for macOS, Windows, Linux, Android, and iOS beta whose assistant builds durable memory across your shelf — on your own API key or an optional built-in plan."
      faqs={FAQS}
    >
      <h2>Memory across your library, not a sidebar chat log</h2>
      <p>
        Upload a book to a web chatbot and the conversation ends when you close the tab. ReadAware turns the trace you
        leave while reading — highlights, notes, questions, and reading progress — into structured, on-device memory in
        SQLite with full-text search. Ask about a difficult paragraph, a character you met ten chapters ago, or a theme
        that connects three different books on your shelf, and the assistant retrieves only the relevant passages and
        memory without replaying an endless chat transcript.
      </p>

      <div className="my-10">
        <Plate
          base="memory"
          locale="en"
          alt="The ReadAware assistant surveying the reader's shelf and recent reading, and naming the thread that runs through it."
          caption="The assistant answers from your own shelf, highlights, and reading history."
        />
      </div>

      <h2>A real ebook reader first, AI only when you ask</h2>
      <p>
        AI never takes over the page. Underneath is a calm, offline-first reader for DRM-free EPUB, MOBI, AZW3, FB2,
        PDF, DOCX, ODT, RTF, Markdown, TXT, HTML, and comic archives (CBZ, CBR, CB7, CBT). Read without an account,
        highlight and annotate offline, manage tags, series, and ratings, or turn on sentence-by-sentence focus reading.
        If you never connect a model, every reading and library feature still works completely.
      </p>

      <h2>How ReadAware compares with other AI reading tools</h2>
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
              <td>Core surface</td>
              <td>Local-first desktop &amp; mobile ebook reader</td>
              <td>Cloud web workspace for uploaded files</td>
              <td>Cloud read-it-later &amp; newsletter app</td>
            </tr>
            <tr>
              <td>Original files &amp; offline reading</td>
              <td>Stored on disk, works fully offline</td>
              <td>Requires cloud upload and internet</td>
              <td>Cloud library, offline cache</td>
            </tr>
            <tr>
              <td>Cross-book memory</td>
              <td>Persistent local memory + SQLite FTS across your shelf</td>
              <td>Scoped per notebook or single document</td>
              <td>Highlight review and Ghostreader prompts</td>
            </tr>
            <tr>
              <td>Bring your own API key (BYOK)</td>
              <td>Yes, free on every plan (provider fees separate)</td>
              <td>No</td>
              <td>No</td>
            </tr>
            <tr>
              <td>Extensible AI tools</td>
              <td>Sandboxed plugins hand the assistant new tools</td>
              <td>Fixed built-in features</td>
              <td>Fixed built-in prompts</td>
            </tr>
            <tr>
              <td>License</td>
              <td>Open source (AGPL-3.0)</td>
              <td>Proprietary</td>
              <td>Proprietary</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2>Plugins teach the assistant new skills</h2>
      <p>
        ReadAware's sandboxed <Link to="/docs/plugins/">plugin system</Link> extends both the reader and the agent.
        Marketplace plugins add streaming contextual dictionaries, read-aloud voices, editorial themes, RSS feeds, Open
        Library metadata lookup, and library actions — and plugins can expose typed tools that the assistant uses inside
        the same permission boundaries.
      </p>

      <h2>Honest privacy boundary: local storage vs remote AI</h2>
      <p>
        Local-first storage does not mean AI inference runs offline. Your books, highlights, notes, and memory stay in a
        local database on your device, and optional sync (via the ReadAware relay or your own WebDAV server) is
        end-to-end encrypted. When you ask the AI a question, ReadAware sends only the relevant passages, memory, and
        prompt over HTTPS to the remote model provider you selected. Use your own API key to talk directly to your
        provider with no ReadAware middleman, or pick Pro/Max for built-in AI metered strictly by token count without
        request logging. See <Link to="/pricing/">plans and pricing</Link> and the{" "}
        <Link to="/privacy/">privacy policy</Link> for full details.
      </p>
    </TopicPage>
  ),
});

const FAQS: TopicFaq[] = [
  {
    question: "Do I have to pay ReadAware to use AI?",
    answer:
      "No. ReadAware charges no AI subscription fee when you bring your own API key on any plan. Your chosen model provider bills you directly for API usage. Paid Pro and Max plans are optional if you want built-in AI without managing keys.",
  },
  {
    question: "Is AI inference offline?",
    answer:
      "No. Local reading, search, highlights, and notes work fully offline, but asking the AI assistant sends the relevant passage and context to your chosen remote model provider.",
  },
  {
    question: "Does ReadAware upload my entire library to the AI?",
    answer:
      "No. Your books and reading memory live in local SQLite on your device. When you ask a question, ReadAware retrieves only the relevant context for that query rather than uploading your whole shelf.",
  },
  {
    question: "Which ebook formats work with the AI assistant?",
    answer:
      "EPUB, MOBI, AZW3, FB2, PDF, DOCX, ODT, RTF, Markdown, TXT, and HTML all share the same reading, highlighting, and AI context model, with no format conversion.",
  },
  {
    question: "Can I use ReadAware without AI at all?",
    answer:
      "Yes. If you never configure an API key or paid plan, ReadAware works as a complete free, open-source, offline ebook reader and library manager.",
  },
];
