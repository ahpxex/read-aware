/** An estimate in words as short as the language allows: `6 min`, `1 hr 20 min`, `12 hr`. */
export function durationText(minutes: number, locale: string): string {
  const unit = (value: number, name: "hour" | "minute") => {
    const text = new Intl.NumberFormat(locale, { style: "unit", unit: name, unitDisplay: "short" }).format(value);
    // Turkish abbreviates with a full stop of its own, which reads as the end of a sentence.
    return locale.startsWith("tr") ? text.replace(/\.$/, "") : text;
  };
  if (minutes < 60) return unit(Math.max(1, Math.round(minutes)), "minute");
  // The further off, the less a minute more or less says.
  const rounded = minutes < 600 ? Math.round(minutes / 5) * 5 : Math.round(minutes / 60) * 60;
  const hours = Math.floor(rounded / 60);
  const rest = rounded % 60;
  if (!rest) return unit(hours, "hour");
  const joint = /^(zh|ja)/.test(locale) ? "" : " ";
  return `${unit(hours, "hour")}${joint}${unit(rest, "minute")}`;
}
