/** The calendar date (YYYY-MM-DD) of an instant in a time zone. A bare date is taken as already local. */
export function localDate(instantOrDate: string, timeZone: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(instantOrDate)) return instantOrDate;
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(new Date(instantOrDate));
  const get = (type: string) => parts.find((p) => p.type === type)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function dayNumber(date: string): number {
  return Math.round(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
}

/** Days from delivery to now, delivery day being day 0. */
export function daysSinceDelivery(deliveredOn: string, virtualNow: string, timeZone: string): number {
  return dayNumber(localDate(virtualNow, timeZone)) - dayNumber(localDate(deliveredOn, timeZone));
}

/** Whether `date` is within `years` calendar years of `deliveredOn` (the anniversary day is inside). */
export function withinYearsOf(deliveredOn: string, date: string, years: number, timeZone: string): boolean {
  const start = localDate(deliveredOn, timeZone);
  const [y, m, d] = start.split("-").map(Number) as [number, number, number];
  // A Feb 29 anniversary in a year without one falls on Feb 28, not Mar 1.
  const lastDayOfMonth = new Date(Date.UTC(y + years, m, 0)).getUTCDate();
  const end = new Date(Date.UTC(y + years, m - 1, Math.min(d, lastDayOfMonth))).toISOString().slice(0, 10);
  return localDate(date, timeZone) <= end;
}
