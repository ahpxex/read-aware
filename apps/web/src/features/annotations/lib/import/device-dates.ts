/**
 * Dates as reading devices write them, read only when the reading is
 * certain. A device writes local time without a zone; a date whose day and
 * month could be swapped, or that names a month in an unknown language, is
 * dropped rather than guessed.
 */

const MONTHS: Record<string, number> = {};
const monthNames: string[][] = [
  // en, de, fr, es, it, pt, nl, ru (genitive, as dates write it)
  ["january", "januar", "janvier", "enero", "gennaio", "janeiro", "januari", "января"],
  ["february", "februar", "février", "febrero", "febbraio", "fevereiro", "februari", "февраля"],
  ["march", "märz", "mars", "marzo", "marzo", "março", "maart", "марта"],
  ["april", "april", "avril", "abril", "aprile", "abril", "april", "апреля"],
  ["may", "mai", "mai", "mayo", "maggio", "maio", "mei", "мая"],
  ["june", "juni", "juin", "junio", "giugno", "junho", "juni", "июня"],
  ["july", "juli", "juillet", "julio", "luglio", "julho", "juli", "июля"],
  ["august", "august", "août", "agosto", "agosto", "agosto", "augustus", "августа"],
  ["september", "september", "septembre", "septiembre", "settembre", "setembro", "september", "сентября"],
  ["october", "oktober", "octobre", "octubre", "ottobre", "outubro", "oktober", "октября"],
  ["november", "november", "novembre", "noviembre", "novembre", "novembro", "november", "ноября"],
  ["december", "dezember", "décembre", "diciembre", "dicembre", "dezembro", "december", "декабря"],
];
for (const [index, names] of monthNames.entries()) for (const name of names) MONTHS[name] = index + 1;
// English abbreviations ("Mar 3, 2020").
for (const [index, names] of monthNames.entries()) MONTHS[names[0].slice(0, 3)] ??= index + 1;

const TIME = /(\d{1,2}):(\d{2})(?::(\d{2}))?/;
const PM = /\b(pm|p\.m\.)|下午|午後|晚上/i;
const AM = /\b(am|a\.m\.)|上午|午前|早上/i;

function localDate(year: number, month: number, day: number, text: string): string | undefined {
  const time = TIME.exec(text);
  let hour = time ? Number(time[1]) : 0;
  const minute = time ? Number(time[2]) : 0;
  const second = time?.[3] ? Number(time[3]) : 0;
  if (time) {
    const pm = PM.test(text),
      am = AM.test(text);
    if (pm || am) {
      // Japanese clocks count 午前0時–11時; English ones 12 AM. Both fold the same way.
      if (hour > 12) return undefined;
      hour = (hour % 12) + (pm ? 12 : 0);
    }
  }
  const date = new Date(year, month - 1, day, hour, minute, second);
  // Round trip: no day 31 of April, no hour 25.
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute ||
    date.getSeconds() !== second ||
    year < 1990 ||
    date.getTime() > Date.now() + 24 * 3600_000
  )
    return undefined;
  return date.toISOString();
}

/** A Kindle "Added on …" date, in whichever language the device used. */
export function parseKindleDate(text: string): string | undefined {
  const cjk = /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/.exec(text);
  if (cjk) return localDate(Number(cjk[1]), Number(cjk[2]), Number(cjk[3]), text.slice(cjk.index + cjk[0].length));
  const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) return localDate(Number(iso[1]), Number(iso[2]), Number(iso[3]), text.slice(iso.index + iso[0].length));
  const lower = text.toLowerCase();
  // "January 5, 2020" (US English): month, day, year.
  const monthFirst = /(\p{L}+)\.?\s+(\d{1,2}),?\s+(\d{4})/u.exec(lower);
  if (monthFirst && MONTHS[monthFirst[1]])
    return localDate(
      Number(monthFirst[3]),
      MONTHS[monthFirst[1]],
      Number(monthFirst[2]),
      lower.slice(monthFirst.index + monthFirst[0].length),
    );
  // "5 January 2020", "5. Januar 2020", "5 de enero de 2020": day, month, year.
  const dayFirst = /(\d{1,2})\.?\s+(?:de\s+)?(\p{L}+)\.?\s+(?:de\s+)?(\d{4})/u.exec(lower);
  if (dayFirst && MONTHS[dayFirst[2]])
    return localDate(
      Number(dayFirst[3]),
      MONTHS[dayFirst[2]],
      Number(dayFirst[1]),
      lower.slice(dayFirst.index + dayFirst[0].length),
    );
  return undefined;
}

/** KOReader's `datetime`: `YYYY-MM-DD HH:MM:SS`, local time. */
export function parseKoreaderDate(text: string): string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}:\d{2}:\d{2})$/.exec(text.trim());
  return match ? localDate(Number(match[1]), Number(match[2]), Number(match[3]), match[4]) : undefined;
}

/** Kobo's `DateCreated`: ISO 8601, UTC when it names no zone. */
export function parseKoboDate(text: string): string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/.exec(text.trim());
  if (!match) return undefined;
  const zone = match[8] ?? "Z";
  const time = Date.parse(
    `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}${match[7] ?? ""}${zone}`,
  );
  if (!Number.isFinite(time) || time > Date.now() + 24 * 3600_000 || time < Date.UTC(1990, 0, 1)) return undefined;
  return new Date(time).toISOString();
}
