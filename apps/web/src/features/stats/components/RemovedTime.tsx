import { useTranslation } from "@/i18n";
import { removedIn, type ReadingRecord } from "../lib/reading-record";
import { spokenTime } from "../lib/words";

type Props = { record: ReadingRecord; period: string };

/** Less than a minute is not worth a word. */
export const saysRemoved = (record: ReadingRecord, period: string) => removedIn(record, period) >= 60_000;

/** Time that went to books no longer in the library: said once, at the foot, and in no figure above it. */
export function RemovedTime({ record, period }: Props) {
  const { t } = useTranslation("stats");
  if (!saysRemoved(record, period)) return null;
  return (
    <p className="mt-12 text-label text-fg-subtle">
      {t("removed", { duration: spokenTime(removedIn(record, period)) })}
    </p>
  );
}
