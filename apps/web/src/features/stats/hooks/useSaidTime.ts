import { useTranslation } from "@/i18n";
import { spokenTime } from "../lib/words";

/** A time as a sentence says it: `less than a minute`, where a figure beside a cover has `<1m`. */
export function useSaidTime(): (ms: number) => string {
  const { t } = useTranslation("stats");
  return (ms) => (ms < 60_000 ? t("underMinute") : spokenTime(ms));
}
