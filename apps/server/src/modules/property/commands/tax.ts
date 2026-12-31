import crypto from "node:crypto";
import { setTax as command } from "@hms/contract/property/tax";
import { workingDay } from "../../../kernel/businessDate.ts";
import { sayNight } from "../../../kernel/nights.ts";
import { taxRateOn } from "../../../kernel/tax.ts";
import { handle } from "../../../runner/handler.ts";

export const setTax = handle(command, ({ kind, rateBp, from }, { db, now, person, changed, refuse }) => {
  if (person.role !== "MGT" && person.role !== "FIN") throw refuse("NOT_YOURS", "Only Finance and managers change tax settings.");
  const today = workingDay(db, now);
  if (from < today) throw refuse("IN_THE_PAST", `A tax can't change before ${sayNight(today)}. Bills already made keep their tax.`, { field: "from" });
  const before = { kind, from, rateBp: taxRateOn(db, kind, from) };
  const after = { kind, from, rateBp };
  const { id, version } = db.prepare(`
    INSERT INTO tax_codes (id, kind, from_day, rate_bp, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (kind, from_day) DO UPDATE SET rate_bp = excluded.rate_bp, version = version + 1 RETURNING id, version`)
    .get(crypto.randomUUIDv7(), kind, from, rateBp, now, person.personId) as { id: string; version: number };
  changed({ topic: "hotel", record: "taxCode", id, version, before, after, central: after });
  return { taxCodeId: id };
});
