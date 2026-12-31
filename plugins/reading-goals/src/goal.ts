const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

/** The reader's calendar day, as the app keeps reading time by: `YYYY-MM-DD`. */
export function dayOf(date: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** Days are counted on the calendar, not in hours: a clock change makes none longer. */
const dayBefore = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10);

export type Progress = {
  /** Whole minutes read today. */
  minutes: number;
  goal: number;
  met: boolean;
  /** Days on end the goal was met, today among them once it is. */
  streak: number;
};

/** Where the reader stands today, by the time read each day (`daily`, in milliseconds). */
export function progress(daily: Readonly<Record<string, number>>, goal: number, today: string): Progress {
  const minutesOn = (day: string) => Math.floor((daily[day] ?? 0) / MINUTE_MS);
  const metOn = (day: string) => minutesOn(day) >= goal;
  const met = metOn(today);
  let streak = 0;
  for (let day = met ? today : dayBefore(today); metOn(day); day = dayBefore(day)) streak++;
  return { minutes: minutesOn(today), goal, met, streak };
}
