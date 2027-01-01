import { calendarDay } from "../../kernel/businessDate.ts";

const NEWEST = 96;
const DAYS = 30;
const MONTHS = 12;

/**
 * Which backups to keep, by the times they were made: the newest 96, which is a day of quarter-hours, the last one of
 * each of 30 days, and the last one of each of 12 months. Days without a backup don't count. So a hotel that was shut for
 * a season, or whose clock was wrong, does not lose its old ones at once.
 */
const keepOf = (times: readonly number[]): number[] => {
  const newestFirst = times.toSorted((a, b) => b - a);
  const lastOfEach = (periodOf: (day: string) => string, most: number) => {
    const last = new Map<string, number>();
    for (const at of newestFirst) {
      const period = periodOf(calendarDay(at));
      if (!last.has(period)) last.set(period, at);
    }
    return [...last.values()].slice(0, most);
  };
  return [...newestFirst.slice(0, NEWEST), ...lastOfEach((day) => day, DAYS), ...lastOfEach((day) => day.slice(0, 7), MONTHS)];
};

/** Ones with a later date than the one just made are from a wrong clock, or a time that was lost. They count apart, so they push out nothing. */
export const toKeep = (times: readonly number[], justMade: number): Set<number> =>
  new Set([...keepOf(times.filter((at) => at <= justMade)), ...keepOf(times.filter((at) => at > justMade))]);
