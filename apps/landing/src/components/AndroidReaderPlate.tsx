import type { TopicLocale } from "./TopicPage";

// Cache-buster for the captures (bump when replacing the files).
export const SHOT_VERSION = "?v=0611";

const ALT_TEXT: Record<TopicLocale, string> = {
  en: "Pride and Prejudice open in ReadAware on Android, with the chapter text, reading progress, and reader toolbar visible.",
  zh: "Android 版 ReadAware 正在阅读《傲慢与偏见》，显示正文、阅读进度和工具栏。",
  "zh-hant": "Android 版 ReadAware 正在閱讀《傲慢與偏見》，顯示正文、閱讀進度與工具列。",
  ja: "Android 版 ReadAware で『高慢と偏見』を開いた画面。本文、読書進捗、リーダーツールバーが表示されている。",
};

const CAPTION_TEXT: Record<TopicLocale, string> = {
  en: "ReadAware 0.6.11 on Android 16. Captured in a Pixel 7 emulator.",
  zh: "ReadAware 0.6.11，Android 16，Pixel 7 模拟器实拍。",
  "zh-hant": "ReadAware 0.6.11，Android 16，Pixel 7 模擬器實拍。",
  ja: "ReadAware 0.6.11（Android 16、Pixel 7 エミュレータで撮影）。",
};

export function AndroidReaderPlate({ locale = "en" }: { locale?: TopicLocale }) {
  return (
    <figure className="mx-auto my-10 max-w-80">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcSet={`/screenshots/android-reader-dark.png${SHOT_VERSION}`} />
        <img
          src={`/screenshots/android-reader-light.png${SHOT_VERSION}`}
          alt={ALT_TEXT[locale]}
          width={1080}
          height={2400}
          loading="eager"
          fetchPriority="high"
          className="block h-auto w-full border border-border-strong"
        />
      </picture>
      <figcaption className="mt-3 text-[0.9375rem] leading-normal text-fg-muted">{CAPTION_TEXT[locale]}</figcaption>
    </figure>
  );
}
