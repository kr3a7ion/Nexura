import { businessDate } from "../../kernel/businessDate.ts";
import type { Db } from "../../kernel/db.ts";
import { lastLine } from "../../runner/audit.ts";
import { journalOf, owedOn } from "../finance/public.ts";

/** What a copy must have in common with the hotel's records: the last thing anyone did, the day's money, and what is owed. */
export function totalsOf(db: Db) {
  const day = businessDate(db) ?? "";
  return { lastLine: lastLine(db), day, journal: journalOf(db, day), owedKobo: owedOn(db, day) };
}
export type Totals = ReturnType<typeof totalsOf>;

export const isWhole = (db: Db): boolean => db.pragma("integrity_check", { simple: true }) === "ok";
