import type { Locale } from "./i18n";

// Register only substantive pages with real routes and localized content.
export type TopicPage = { path: string; label: string };

export const TOPIC_PAGES: readonly TopicPage[] = [
  { path: "/ai-ebook-reader", label: "AI ebook reader" },
  { path: "/open-source-ebook-reader", label: "Open-source ebook reader" },
  { path: "/calibre-alternative", label: "Calibre alternative" },
  { path: "/koreader-alternative", label: "KOReader alternative" },
  { path: "/koodo-reader-alternative", label: "Koodo Reader alternative" },
  { path: "/epub-reader-for-windows", label: "EPUB reader for Windows" },
  { path: "/epub-reader-for-android", label: "EPUB reader for Android" },
  { path: "/cbz-cbr-reader", label: "CBZ & CBR comic reader" },
];

export const CHINESE_TOPICS: readonly TopicPage[] = [
  { path: "/zh/ai-ebook-reader", label: "AI 电子书阅读器" },
  { path: "/zh/calibre-alternative", label: "Calibre 替代" },
  { path: "/zh/koodo-reader-alternative", label: "Koodo Reader 替代" },
  { path: "/zh/epub-reader-for-windows", label: "Windows EPUB 阅读器" },
  { path: "/zh/epub-reader-for-android", label: "Android EPUB 阅读器" },
];

export const ZH_HANT_TOPICS: readonly TopicPage[] = [
  { path: "/zh-hant/ai-ebook-reader", label: "AI 電子書閱讀器" },
  { path: "/zh-hant/calibre-alternative", label: "Calibre 替代" },
  { path: "/zh-hant/epub-reader-for-windows", label: "Windows EPUB 閱讀器" },
  { path: "/zh-hant/epub-reader-for-android", label: "Android EPUB 閱讀器" },
];

export const JA_TOPICS: readonly TopicPage[] = [
  { path: "/ja/ai-ebook-reader", label: "AI 電子書籍リーダー" },
  { path: "/ja/calibre-alternative", label: "Calibre の代替" },
  { path: "/ja/epub-reader-for-windows", label: "Windows 向け EPUB リーダー" },
  { path: "/ja/epub-reader-for-android", label: "Android 向け EPUB リーダー" },
];

export function topicPagesForLocale(locale: Locale): readonly TopicPage[] {
  switch (locale) {
    case "en":
      return TOPIC_PAGES;
    case "zh":
      return CHINESE_TOPICS;
    case "zh-hant":
      return ZH_HANT_TOPICS;
    case "ja":
      return JA_TOPICS;
    default:
      return [];
  }
}
