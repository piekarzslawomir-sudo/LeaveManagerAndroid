export function dateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addDays(date: Date, days: number): Date {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

export function easterSunday(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}

export function polishHolidays(year: number): Set<string> {
  const easter = easterSunday(year);
  const fixed = [
    `${year}-01-01`, `${year}-01-06`,
    `${year}-05-01`, `${year}-05-03`,
    `${year}-08-15`, `${year}-11-01`, `${year}-11-11`,
    `${year}-12-25`, `${year}-12-26`
  ];
  // Christmas Eve became a statutory public holiday in Poland in 2025.
  if (year >= 2025) fixed.push(`${year}-12-24`);
  return new Set([
    ...fixed,
    dateKey(easter),
    dateKey(addDays(easter, 1)),
    dateKey(addDays(easter, 49)),
    dateKey(addDays(easter, 60))
  ]);
}

export function countWorkingDays(start: Date, end: Date, companyHolidayDates: Set<string>): number {
  const holidays = new Set<string>(companyHolidayDates);
  for (let year = start.getUTCFullYear(); year <= end.getUTCFullYear(); year++) {
    for (const day of polishHolidays(year)) holidays.add(day);
  }

  let count = 0;
  for (let day = new Date(start); day <= end; day = addDays(day, 1)) {
    const weekday = day.getUTCDay();
    const key = dateKey(day);
    if (weekday !== 0 && weekday !== 6 && !holidays.has(key)) count++;
  }
  return count;
}

export function overlaps(startA: string, endA: string, startB: string, endB: string): boolean {
  return startA <= endB && startB <= endA;
}
