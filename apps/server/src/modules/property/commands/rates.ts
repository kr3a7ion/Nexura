import * as contract from "@hms/contract/property/rates";
import type { AppError, Extra } from "../../../kernel/appError.ts";
import { workingDay } from "../../../kernel/businessDate.ts";
import type { Db } from "../../../kernel/db.ts";
import { sayNight } from "../../../kernel/nights.ts";
import type { Identity } from "../../../runner/access.ts";
import { handle } from "../../../runner/handler.ts";
import { addPlan, changePlan, cover, getPlan, mustBeNewPlanName, removePlan, setPrice } from "../plans.ts";
import { rulesOn } from "../prices.ts";
import { getType } from "../types.ts";

function mustBeManager(person: Identity, refuse: (code: "NOT_YOURS", message: string) => AppError): void {
  if (person.role !== "MGT") throw refuse("NOT_YOURS", "Only a hotel manager changes rates.");
}

function mustNotBePast(
  { db, now, refuse }: { db: Db; now: number; refuse(code: "IN_THE_PAST", message: string, extra?: Extra): AppError }, nights: readonly string[],
): void {
  const today = workingDay(db, now);
  if (nights.some((night) => night < today)) throw refuse("IN_THE_PAST", `Nights before ${sayNight(today)} can't be changed.`);
}

const addRatePlan = handle(contract.addRatePlan, (plan, context) => {
  mustBeManager(context.person, context.refuse);
  mustBeNewPlanName(context, plan.name);
  for (const id of [...plan.roomTypeIds, ...(plan.price ? [plan.price.roomTypeId] : [])]) getType(context, id);
  return { ratePlanId: addPlan(context, plan) };
});

const changeRatePlan = handle(contract.changeRatePlan, ({ ratePlanId, version, name, dates, isOn, roomTypeIds }, context) => {
  const { db, person, refuse } = context;
  mustBeManager(person, refuse);
  const current = getPlan(context, ratePlanId);
  if (current.version !== version) throw refuse("CHANGED", "Someone else changed this rate plan.", { details: { current } });
  mustBeNewPlanName(context, name, ratePlanId);
  for (const id of roomTypeIds) getType(context, id);
  return changePlan(context, ratePlanId, () => {
    db.prepare("UPDATE rate_plans SET name = ?, dates = ?, is_on = ? WHERE id = ?").run(name, dates, isOn ? 1 : 0, ratePlanId);
    cover(db, ratePlanId, roomTypeIds);
  });
});

const setRatePlanPrice = handle(contract.setRatePlanPrice, ({ ratePlanId, price, from }, context) => {
  mustBeManager(context.person, context.refuse);
  getPlan(context, ratePlanId);
  if (price) getType(context, price.roomTypeId);
  mustNotBePast(context, [from]);
  return changePlan(context, ratePlanId, () => setPrice(context.db, ratePlanId, from, price));
});

const removeRatePlan = handle(contract.removeRatePlan, ({ ratePlanId }, context) => {
  mustBeManager(context.person, context.refuse);
  getPlan(context, ratePlanId);
  removePlan(context, ratePlanId);
  return {};
});

const setNightPrices = handle(contract.setNightPrices, ({ ratePlanId, squares, priceKobo }, context) => {
  const { db, now, person, changed, refuse } = context;
  mustBeManager(person, refuse);
  getPlan(context, ratePlanId);
  for (const id of new Set(squares.map(({ roomTypeId }) => roomTypeId))) getType(context, id);
  mustNotBePast(context, squares.map(({ night }) => night));
  const clear = db.prepare("DELETE FROM rate_days WHERE rate_plan_id = ? AND room_type_id = ? AND night = ?");
  const set = db.prepare("INSERT OR REPLACE INTO rate_days (rate_plan_id, room_type_id, night, price_kobo) VALUES (?, ?, ?, ?)");
  const read = db.prepare("SELECT price_kobo FROM rate_days WHERE rate_plan_id = ? AND room_type_id = ? AND night = ?").pluck();
  const before = squares.map((square) => ({ ...square, priceKobo: read.get(ratePlanId, square.roomTypeId, square.night) ?? null }));
  for (const { roomTypeId, night } of squares) {
    if (priceKobo === null) clear.run(ratePlanId, roomTypeId, night);
    else set.run(ratePlanId, roomTypeId, night, priceKobo);
  }
  const version = db.prepare("UPDATE rate_plans SET version = version + 1, updated_at = ? WHERE id = ? RETURNING version").pluck().get(now, ratePlanId) as number;
  const after = { squares: squares.map((square) => ({ ...square, priceKobo })) };
  changed({ topic: "rates", record: "nightPrices", id: ratePlanId, version, before: { squares: before }, after, central: after });
  return { version };
});

const setNightRules = handle(contract.setNightRules, ({ squares, isClosed, minNights }, context) => {
  const { db, person, now, changed, refuse } = context;
  mustBeManager(person, refuse);
  const byType = Map.groupBy(squares, ({ roomTypeId }) => roomTypeId);
  for (const id of byType.keys()) getType(context, id);
  mustNotBePast(context, squares.map(({ night }) => night));
  const set = db.prepare("INSERT OR REPLACE INTO night_rules (room_type_id, night, is_closed, min_nights) VALUES (?, ?, ?, ?)");
  const bump = db.prepare("UPDATE room_types SET version = version + 1, updated_at = ? WHERE id = ? RETURNING version").pluck();
  for (const [roomTypeId, ofType] of byType) {
    const before = ofType.map(({ night }) => ({ night, ...rulesOn(db, roomTypeId, night) }));
    for (const { night } of ofType) set.run(roomTypeId, night, isClosed ? 1 : 0, minNights);
    const after = { nights: ofType.map(({ night }) => ({ night, isClosed, minNights })) };
    const version = bump.get(now, roomTypeId) as number;
    changed({ topic: "nights", record: "nightRules", id: roomTypeId, version, before: { nights: before }, after, central: after });
  }
  return {};
});

export const rateHandlers = [addRatePlan, changeRatePlan, setRatePlanPrice, removeRatePlan, setNightPrices, setNightRules];
