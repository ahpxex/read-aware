import { createFileRoute, Link } from "@tanstack/react-router";
import { Plate } from "../components/Plate";
import { TopicPage, type TopicFaq } from "../components/TopicPage";

export const Route = createFileRoute("/calibre-alternative")({
  head: () => ({
    meta: [
      { title: "A Modern Calibre Alternative: Ebook Library and Reader — ReadAware" },
      {
        name: "description",
        content:
          "Free, open-source Calibre alternative for Windows, macOS, Linux and Android: tags, series, ratings, batch edits, original files read without conversion, and desktop Calibre library import.",
      },
    ],
  }),
  component: () => (
    <TopicPage
      title="A modern Calibre alternative that organizes and reads"
      lead="ReadAware is a free, open-source ebook library for Windows, macOS, Linux, and Android. It keeps what you rely on Calibre for — metadata, tags, series, ratings, batch edits — reads your original files without converting them, and on the desktop a built-in plugin brings your Calibre library across."
      faqs={FAQS}
    >
      <h2>A library manager, not just a viewer</h2>
      <p>
        Import single books or a whole folder. ReadAware reads the metadata already inside each file — title, authors
        and their sort name, series and number, publisher, publication date, language, identifiers such as the ISBN, and
        the description — including the series and author-sort fields Calibre writes into the EPUBs it saves. Edit any
        field and your value wins; reset it and the file’s value comes back.
      </p>
      <ul>
        <li>
          <strong>Tags and ratings.</strong> Your own tags in any language, renamed or merged in one place, and
          half-star ratings.
        </li>
        <li>
          <strong>Batch editing.</strong> Select many books and set authors, series, publisher, language, tags, or
          rating for all of them in one step.
        </li>
        <li>
          <strong>Collections and sorting.</strong> Group the shelf into collections; sort by author’s sort name, title,
          date added, or progress.
        </li>
        <li>
          <strong>Covers and catalog data.</strong> Pick your own cover image. The built-in Open Library plugin fills in
          publisher, date, description, and a cover when you ask it to.
        </li>
        <li>
          <strong>Duplicates.</strong> Importing a file that is already on the shelf is recognized instead of creating a
          second copy.
        </li>
      </ul>

      <h2>Calibre and ReadAware side by side</h2>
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
              <td>Metadata, tags, series, ratings</td>
              <td>Yes</td>
              <td>Yes</td>
            </tr>
            <tr>
              <td>Batch editing</td>
              <td>Yes</td>
              <td>Yes</td>
            </tr>
            <tr>
              <td>Finding books</td>
              <td>Search syntax, virtual libraries</td>
              <td>Collections, grouping and sorting, or ask the assistant in plain words</td>
            </tr>
            <tr>
              <td>Reading</td>
              <td>A separate viewer window</td>
              <td>The center of the app: highlights, notes, progress</td>
            </tr>
            <tr>
              <td>Format conversion</td>
              <td>Yes</td>
              <td>Not needed: original files open directly</td>
            </tr>
            <tr>
              <td>Between devices</td>
              <td>Content server, send to device</td>
              <td>End-to-end encrypted sync via ReadAware relay or your own WebDAV server</td>
            </tr>
            <tr>
              <td>License</td>
              <td>GPL-3.0</td>
              <td>AGPL-3.0</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2>Ask instead of writing a search query</h2>
      <p>
        Calibre’s power users learn its search language and save virtual libraries. In ReadAware you can ask the
        assistant: “which unread books did I rate four stars or more?”, “tag everything by Camus as existentialism”,
        “put the books from my Sci-fi folder in a collection”. It filters the shelf by text, tag, rating, reading
        status, format, and collection, edits metadata and tags with you, and can search inside a book’s text. The
        assistant runs on an API key you bring or on a paid plan; without it, the library and reader work completely.
      </p>

      <h2>Reading is the main event</h2>
      <p>
        EPUB, MOBI, AZW3, FB2, PDF, DOCX, ODT, RTF, Markdown, TXT, HTML, and CBZ/CBR/CB7/CBT comics open in one reader
        with the same highlights, notes, and reading progress — no conversion, so the file you import is the file you
        keep. Reflowable books let you set the font, spacing, and margins; PDFs and comics keep their layout. You can
        also import existing highlights and notes from Kindle (<code>My Clippings.txt</code>), KOReader (
        <code>.sdr</code> sidecars), and Kobo (<code>KoboReader.sqlite</code>).
      </p>

      <div className="my-10">
        <Plate
          base="library"
          locale="en"
          alt="The ReadAware library — a grid of book covers, from Pride and Prejudice and Ulysses to Leaves of Grass."
          caption="The ReadAware library on the desktop."
        />
      </div>

      <h2>Bring your Calibre library</h2>
      <p>
        The <strong>Calibre Import</strong> plugin built into the desktop app moves a Calibre library in one pass.
        Choose your Calibre library folder; the plugin reads Calibre’s own database (<code>metadata.db</code>) directly,
        so Calibre does not need to be installed or running, and nothing in the folder is changed. For every book it
        brings:
      </p>
      <ul>
        <li>
          the book file — one per book, preferring a format ReadAware reads best; other formats are skipped and listed
        </li>
        <li>title, authors and author sort, series and series number</li>
        <li>tags and your rating</li>
        <li>publisher, publication date, language, identifiers such as the ISBN, and the description</li>
        <li>the cover you set in Calibre</li>
      </ul>
      <p>
        Run it again later and only books that are new in Calibre are imported. Calibre’s custom columns, its own
        annotations, and virtual libraries or saved searches are not carried over.
      </p>

      <h2>What ReadAware leaves out on purpose</h2>
      <ul>
        <li>
          <strong>Format conversion.</strong> Every supported format is read as it is, so there is nothing to convert.
        </li>
        <li>
          <strong>Several libraries and several formats of one book.</strong> One shelf, and one file for each book.
        </li>
        <li>
          <strong>Send to device and a content server.</strong> Your devices share the library through encrypted sync
          instead.
        </li>
        <li>
          <strong>DRM removal.</strong> ReadAware reads DRM-free files and says clearly when a file is protected.
        </li>
      </ul>
      <p>
        If you depend on one of these, Calibre still does it well. For organizing and actually reading a DRM-free
        library, ReadAware does both in one place — and it is{" "}
        <Link to="/open-source-ebook-reader/">open source and local-first</Link>.
      </p>
    </TopicPage>
  ),
});

const FAQS: TopicFaq[] = [
  {
    question: "Do I need Calibre installed to import my library?",
    answer:
      "No. The Calibre Import plugin reads the library folder and its metadata.db file itself. Calibre does not need to be installed or running, and the folder is only read, never changed.",
  },
  {
    question: "What happens to books stored in several formats?",
    answer:
      "ReadAware keeps one file per book. The plugin imports the format ReadAware reads best — for example the EPUB when there is also a MOBI — and lists the formats it skipped.",
  },
  {
    question: "Can I keep using Calibre alongside ReadAware?",
    answer:
      "Yes. Your Calibre library stays as it is, and running the import again brings in only the books added in Calibre since the last run.",
  },
  {
    question: "Is ReadAware free?",
    answer:
      "Yes. The library, the reader, highlights, notes, and plugins are free and open source under AGPL-3.0. Free accounts sync notes, highlights, and progress with no practical limit, plus 50 MB of book files; paid plans expand storage and can include built-in AI.",
  },
];
