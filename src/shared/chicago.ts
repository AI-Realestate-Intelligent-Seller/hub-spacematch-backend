// Chicago wall-clock helpers for scheduling (the team works in Central time).
const fmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

/** Chicago date/time parts at `t`, plus the UTC offset in hours (-5 or -6). */
export function chicagoParts(t: number) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map(x => [x.type, x.value]));
  const [y = 0, m = 1, d = 1, hh = 0, mm = 0] = [p.year, p.month, p.day, p.hour, p.minute].map(Number);
  const off = Math.round((Date.UTC(y, m - 1, d, hh, mm) - Math.floor(t / 60000) * 60000) / 36e5);
  return { y, m, d, hh, mm, off };
}

/** Next instant at or after `t` when it is `hour`:00 in Chicago. */
export function nextChicagoHour(t: number, hour: number): number {
  const p = chicagoParts(t);
  const at = (dayShift: number) => Date.UTC(p.y, p.m - 1, p.d + dayShift, hour, 0) - p.off * 36e5;
  const today = at(0);
  return today >= t ? today : at(1);
}

/** `t` if it falls between 8am and 9pm Chicago, else the next 8am (don't email people at night). */
export function chicagoDaytime(t: number, from = 8, to = 21): number {
  const { hh } = chicagoParts(t);
  return hh >= from && hh < to ? t : nextChicagoHour(t, from);
}

/** Chicago calendar date at `t`, YYYY-MM-DD. */
export const chicagoDay = (t = Date.now()) => {
  const { y, m, d } = chicagoParts(t);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
};

/** The instant a Chicago calendar date starts (clocks change at 2am, so midnight is never skipped). */
export function chicagoMidnight(day: string): number {
  const utc = Date.parse(`${day}T00:00:00Z`);
  return utc - chicagoParts(utc + 6 * 36e5).off * 36e5;
}
