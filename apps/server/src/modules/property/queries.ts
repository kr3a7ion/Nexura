import * as closures from "@hms/contract/property/closures";
import * as rates from "@hms/contract/property/rates";
import * as types from "@hms/contract/property/roomTypes";
import { TAX_KINDS, taxes as taxesRead } from "@hms/contract/property/tax";
import { addKobo } from "@hms/contract/money";
import { workingDay } from "../../kernel/businessDate.ts";
import { addNights } from "../../kernel/nights.ts";
import { countNights } from "../../kernel/roomCount.ts";
import { hitsOf } from "../../kernel/roomNights.ts";
import { taxRateOn } from "../../kernel/tax.ts";
import { answer } from "../../runner/reader.ts";
import { findPlan, planIds } from "./plans.ts";
import { createPriceList, quoteStay, rulesOn } from "./prices.ts";
import { findType, typeIds } from "./types.ts";

const roomTypes = answer(types.roomTypes, (_query, { db, now }) => {
  const today = workingDay(db, now);
  const roomsOf = db.prepare("SELECT count(*) FROM rooms WHERE room_type_id = ? AND removed_at IS NULL").pluck();
  return {
    items: typeIds(db).map((id) => {
      const { prices, ...type } = findType(db, id)!;
      const { priceKobo } = prices.findLast(({ from }) => from <= today)!;
      return { id, ...type, rooms: roomsOf.get(id) as number, priceKobo, later: prices.filter(({ from }) => from > today) };
    }),
  };
});

const rooms = answer(types.rooms, (_query, { db }) => ({
  items: db.prepare(`
    SELECT id, number, floor, room_type_id AS roomTypeId FROM rooms WHERE removed_at IS NULL ORDER BY floor, length(number), number`)
    .all() as { id: string; number: string; floor: number; roomTypeId: string }[],
}));

const ratePlans = answer(rates.ratePlans, (_query, { db, now }) => {
  const today = workingDay(db, now);
  return {
    items: planIds(db).map((id) => {
      const plan = findPlan(db, id)!;
      const inForce = plan.prices.findLast(({ from }) => from <= today)!.from;
      return { id, ...plan, prices: plan.prices.filter(({ from }) => from >= inForce) };
    }),
  };
});

const rateCalendar = answer(rates.rateCalendar, ({ ratePlanId, from, nights }, { db }) => {
  const price = createPriceList(db, ratePlanId);
  const { roomTypeIds = [] } = findPlan(db, ratePlanId) ?? {};
  return {
    items: Array.from({ length: nights }, (_, i) => addNights(from, i)).flatMap((night) => roomTypeIds.map((roomTypeId) => (
      { night, roomTypeId, ...price(roomTypeId, night), ...rulesOn(db, roomTypeId, night) }))),
  };
});

const quote = answer(rates.quote, (stay, { db }) => {
  const { nights, problem } = quoteStay(db, stay);
  const netKobo = addKobo(...nights.map(({ rateKobo }) => rateKobo));
  const vatKobo = addKobo(...nights.map((night) => night.vatKobo));
  return { nights, netKobo, vatKobo, totalKobo: netKobo + vatKobo, problem };
});

const availability = answer(closures.availability, ({ from, nights }, { db }) => ({ items: countNights(db, from, nights) }));

const closedRooms = answer(closures.closures, (_query, { db, now }) => {
  const rows = db.prepare(`
    SELECT id, room_id AS roomId, from_night AS "from", until_night AS until, reason, created_at AS at FROM room_closures
    WHERE reopened_at IS NULL ORDER BY from_night, id`)
    .all() as { id: string; roomId: string; from: string; until: string | null; reason: string; at: number }[];
  const today = workingDay(db, now);
  return { items: rows.map((row) => ({ ...row, hits: hitsOf(db, row.id, today) })) };
});

const taxes = answer(taxesRead, (_query, { db, now }) => {
  const today = workingDay(db, now);
  const later = db.prepare(`SELECT from_day AS "from", rate_bp AS rateBp FROM tax_codes WHERE kind = ? AND from_day > ? ORDER BY from_day`);
  return {
    items: TAX_KINDS.map((kind) => ({ kind, rateBp: taxRateOn(db, kind, today), later: later.all(kind, today) as { from: string; rateBp: number }[] })),
  };
});

export const propertyReaders = [roomTypes, rooms, ratePlans, rateCalendar, quote, availability, closedRooms, taxes];
