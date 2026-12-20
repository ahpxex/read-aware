import { createFileRoute, Link } from "@tanstack/react-router";
import { AndroidReaderPlate } from "../components/AndroidReaderPlate";
import { TopicPage, type TopicFaq } from "../components/TopicPage";
import { RELEASES_URL } from "../lib/releases";

export const Route = createFileRoute("/epub-reader-for-android")({
  head: () => ({
    meta: [
      { title: "EPUB Reader for Android That Syncs with Your Desktop — ReadAware" },
      {
        name: "description",
        content:
          "Free, open-source Android EPUB, MOBI, PDF, and comic reader. Read offline with highlights, e-ink mode, and E2E encrypted desktop sync. Direct ARM64 APK.",
      },
    ],
  }),
  component: () => (
    <TopicPage
      platform="android"
      title="ReadAware EPUB reader for Android"
      lead="ReadAware on Android is the same reader as on your desktop: your books, your highlights, your place in each of them — free, open source, fully offline, and end-to-end encrypted when it syncs."
      faqs={FAQS}
    >
      <h2>A real reader, not a storefront</h2>
      <p>
        Most EPUB apps on Android are bookstores with a reader attached. ReadAware is only the reader: import your own
        DRM-free files and read them on a calm, paper-toned page, with highlights and notes that stay attached to the
        original text. There is no account to create, no ads, and no catalog pushing you anywhere — your library is the
        books you put in it.
      </p>

      <AndroidReaderPlate />

      <h2>Every format in your pocket</h2>
      <p>
        EPUB, MOBI, AZW3, FB2, PDF, DOCX, ODT, RTF, Markdown, TXT, HTML, and CBZ/CBR/CB7/CBT comic archives all open in
        the same reader with the same selection, highlights, and progress — so your manga and comics live beside your
        novels. Nothing is converted; the original file is what you keep.
      </p>

      <h2>Pick up on your phone where your desktop left off</h2>
      <p>
        With optional sync, the book you were reading at your desk is open at the same paragraph on your phone — books,
        highlights, notes, reading position, and the memory the assistant builds from all of it. Sync is end-to-end
        encrypted through either the ReadAware relay (free: unlimited notes and progress, 50 MB of book files) or your
        own WebDAV server via the WebDAV Sync plugin: the remote server only stores ciphertext, so nobody in the middle
        can read what you read. ReadAware also runs on <Link to="/epub-reader-for-windows/">Windows</Link>, macOS,
        Linux, and iOS (TestFlight beta).
      </p>

      <h2>Installing the APK</h2>
      <p>
        The Android build ships as a direct APK from the{" "}
        <a href={RELEASES_URL} target="_blank" rel="noopener noreferrer">
          GitHub releases page
        </a>{" "}
        — download it on your phone, open it, and confirm the install when Android asks about apps from outside the Play
        Store. Because the source is open (AGPL-3.0), you can inspect the code and the public release workflow. Download
        the signed APK from the official release.
      </p>
      <p>
        See the <Link to="/docs/install/">installation guide</Link> for setup details and{" "}
        <Link to="/pricing/">plans and pricing</Link> for optional sync and built-in AI. Offline reading does not
        require a subscription. AI requests need an internet connection and send the relevant context to your selected
        provider; see the <Link to="/privacy/">privacy policy</Link>.
      </p>
    </TopicPage>
  ),
});

const FAQS: TopicFaq[] = [
  {
    question: "Is ReadAware on the Play Store?",
    answer:
      "Not yet. The Android app ships as a direct APK from the GitHub releases page — the download button on this page points at the latest stable build.",
  },
  {
    question: "Is the Android app free?",
    answer:
      "Yes. Reading, highlights, notes, and the assistant with your own API key are free and complete on Android, just like on desktop. Free accounts sync notes, highlights, and progress with no practical limit, plus 50 MB of book files. Paid plans expand storage and can include built-in AI; BYOK provider charges are separate.",
  },
  {
    question: "Does sync cost anything?",
    answer:
      "Free accounts sync notes, highlights, and progress with no practical limit, plus 50 MB of book files. The paid Sync plan increases storage, while Pro and Max also include built-in AI. The reader itself stays free; BYOK provider charges are separate.",
  },
  {
    question: "Which devices does the APK support?",
    answer:
      "The APK requires Android 7.0 (API 24) or later and a 64-bit ARM (arm64) device. Older Android versions may also need an updated Android System WebView. There is no 32-bit ARM or x86 APK.",
  },
  {
    question: "Does it work offline?",
    answer:
      "Yes. Importing, reading, annotating, and searching are all local. Airplane mode changes nothing about reading.",
  },
];
