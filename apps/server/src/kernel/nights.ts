// Nights and days are text such as "2026-06-24", so they compare and sort as they are.

const DAY_MS = 24 * 60 * 60_000;

export const addNights = (night: string, count: number): string =>
  new Date(Date.parse(night) + count * DAY_MS).toISOString().slice(0, 10);

/** The nights from one day until another. The last day is not a night of the stay. */
export function nightsBetween(from: string, until: string): string[] {
  const count = Math.max(0, (Date.parse(until) - Date.parse(from)) / DAY_MS);
  return Array.from({ length: count }, (_, i) => addNights(from, i));
}

/** "24 June", for a sentence. */
export const sayNight = (night: string): string =>
  new Date(night).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });

/** "24 June, 25 June and 3 more", for a sentence. */
export function sayNights(nights: readonly string[]): string {
  const shown = nights.slice(0, 3).map(sayNight).join(", ");
  return nights.length > 3 ? `${shown} and ${nights.length - 3} more` : shown;
}
