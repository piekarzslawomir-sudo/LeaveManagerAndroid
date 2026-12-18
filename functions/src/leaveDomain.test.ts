import assert from "node:assert/strict";
import test from "node:test";
import { countWorkingDays, easterSunday, overlaps, polishHolidays } from "./leaveDomain";

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

test("Easter Sunday is calculated correctly for 2026", () => {
  assert.equal(easterSunday(2026).toISOString().slice(0, 10), "2026-04-05");
});

test("Polish public holidays include fixed and movable dates", () => {
  const holidays = polishHolidays(2026);
  for (const date of ["2026-01-01", "2026-01-06", "2026-04-05", "2026-04-06", "2026-05-01", "2026-05-03", "2026-05-24", "2026-06-04", "2026-12-24", "2026-12-25", "2026-12-26"]) {
    assert.equal(holidays.has(date), true, `missing ${date}`);
  }
});

test("working days exclude weekends and Polish public holidays", () => {
  assert.equal(countWorkingDays(day("2026-01-01"), day("2026-01-07"), new Set()), 3);
});

test("working days exclude company holidays", () => {
  assert.equal(countWorkingDays(day("2026-01-05"), day("2026-01-09"), new Set(["2026-01-07"])), 3);
});

test("working-day count handles a range crossing calendar years", () => {
  assert.equal(countWorkingDays(day("2026-12-31"), day("2027-01-04"), new Set()), 2);
});

test("a range containing only weekends and holidays has zero working days", () => {
  assert.equal(countWorkingDays(day("2026-01-03"), day("2026-01-04"), new Set()), 0);
});

test("overlap detects intersecting and touching date ranges", () => {
  assert.equal(overlaps("2026-05-01", "2026-05-05", "2026-05-05", "2026-05-08"), true);
  assert.equal(overlaps("2026-05-01", "2026-05-05", "2026-05-06", "2026-05-08"), false);
});

test("overlap is symmetric", () => {
  assert.equal(overlaps("2026-05-03", "2026-05-08", "2026-05-05", "2026-05-06"), overlaps("2026-05-05", "2026-05-06", "2026-05-03", "2026-05-08"));
});


test("Christmas Eve is a public holiday from 2025, not in earlier years", () => {
  assert.equal(polishHolidays(2024).has("2024-12-24"), false);
  assert.equal(polishHolidays(2025).has("2025-12-24"), true);
  assert.equal(countWorkingDays(day("2024-12-24"), day("2024-12-24"), new Set()), 1);
  assert.equal(countWorkingDays(day("2025-12-24"), day("2025-12-24"), new Set()), 0);
});

test("Gregorian Easter calculation covers leap years and century boundaries", () => {
  const expected: Record<number, string> = {
    2024: "2024-03-31",
    2027: "2027-03-28",
    2038: "2038-04-25",
    2049: "2049-04-18",
    2100: "2100-03-28"
  };
  for (const [year, date] of Object.entries(expected)) {
    assert.equal(easterSunday(Number(year)).toISOString().slice(0, 10), date);
  }
});

test("movable Polish holidays remain correct across year boundaries", () => {
  const holidays2027 = polishHolidays(2027);
  assert.equal(holidays2027.has("2027-03-28"), true); // Easter Sunday
  assert.equal(holidays2027.has("2027-03-29"), true); // Easter Monday
  assert.equal(holidays2027.has("2027-05-16"), true); // Pentecost
  assert.equal(holidays2027.has("2027-05-27"), true); // Corpus Christi
  assert.equal(holidays2027.has("2027-12-24"), true); // Christmas Eve
  assert.equal(polishHolidays(2026).has("2026-12-24"), true); // Christmas Eve became a public holiday in 2025
  assert.equal(countWorkingDays(day("2026-12-24"), day("2026-12-24"), new Set()), 0);
});
