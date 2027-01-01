import type { Db } from "./db.ts";
import { addNights } from "./nights.ts";

const TIME_ZONE = "Africa/Lagos";
/** Until this hour the hotel is still selling last night. */
const DAY_STARTS_AT = 6;

/** The hotel's own clock, as "2026-06-24" and an hour from 0 to 23. */
function clock(now: number): { date: string; hour: number } {
  const text = new Date(now).toLocaleString("sv-SE", { timeZone: TIME_ZONE });
  return { date: text.slice(0, 10), hour: Number(text.slice(11, 13)) };
}

const later = (a: string, b: string | null) => (b !== null && b > a ? b : a);

/** A time on a day at the hotel, in milliseconds since 1970. Lagos has no summer time. */
export const timeOn = (day: string, clockTime: string): number => Date.parse(`${day}T${clockTime}:00+01:00`);

export const calendarDay = (now: number): string => clock(now).date;

/** The day the books are on. It is null until setup gives one. */
export const businessDate = (db: Db) => db.prepare("SELECT business_date FROM hotel").pluck().get() as string | null;

/** The calendar day, but still yesterday in the early morning. */
export function hotelDay(now: number): string {
  const { date, hour } = clock(now);
  return hour < DAY_STARTS_AT ? addNights(date, -1) : date;
}

/** The day that arrivals and new nights start from: a walk-in at 1 a.m. buys last night, unless that day is closed. */
export const workingDay = (db: Db, now: number): string => later(hotelDay(now), businessDate(db));

/** The moment a working day is over. */
export const dayEnd = (day: string): number => timeOn(addNights(day, 1), `0${DAY_STARTS_AT}:00`);

/** The same context, with the working day in it. */
export const withToday = <C extends { db: Db; now: number }>(context: C): C & { today: string } =>
  Object.assign(context, { today: workingDay(context.db, context.now) });

/** The day a departure is measured against. Unlike the working day, it changes at midnight. */
export const checkOutDay = (db: Db, now: number): string => later(calendarDay(now), businessDate(db));
