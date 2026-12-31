import crypto from "node:crypto";
import type { AppError } from "../../kernel/appError.ts";
import type { Db } from "../../kernel/db.ts";
import type { Context } from "../../runner/handler.ts";
import { FROM_THE_START } from "./prices.ts";

/** A price given for one room type. Null: every type at its own price. */
export type Price = { roomTypeId: string; priceKobo: number } | null;

export interface RatePlan {
  name: string;
  dates: string;
  isOn: boolean;
  version: number;
  roomTypeIds: string[];
  prices: { from: string; roomTypeId: string | null; priceKobo: number | null }[];
}

type Making = Pick<Context, "db" | "now" | "person" | "changed">;

export function findPlan(db: Db, id: string): RatePlan | undefined {
  const row = db.prepare("SELECT name, dates, is_on AS isOn, version FROM rate_plans WHERE id = ? AND removed_at IS NULL").get(id) as
    { name: string; dates: string; isOn: 0 | 1; version: number } | undefined;
  return row && {
    ...row,
    isOn: row.isOn === 1,
    roomTypeIds: db.prepare(`
      SELECT t.id FROM rate_plan_types p JOIN room_types t ON t.id = p.room_type_id WHERE p.rate_plan_id = ? ORDER BY t.position, t.id`)
      .pluck().all(id) as string[],
    prices: db.prepare(`
      SELECT from_night AS "from", room_type_id AS roomTypeId, price_kobo AS priceKobo FROM rate_plan_prices
      WHERE rate_plan_id = ? ORDER BY from_night`).all(id) as RatePlan["prices"],
  };
}

export function getPlan({ db, refuse }: { db: Db; refuse(code: "NO_SUCH_RATE_PLAN", message: string): AppError }, id: string): RatePlan {
  const plan = findPlan(db, id);
  if (!plan) throw refuse("NO_SUCH_RATE_PLAN", "There is no such rate plan.");
  return plan;
}

export const planIds = (db: Db) => db.prepare("SELECT id FROM rate_plans WHERE removed_at IS NULL ORDER BY id").pluck().all() as string[];

export function mustBeNewPlanName({ db, refuse }: { db: Db; refuse(code: "NAME_TAKEN", message: string, extra: object): AppError }, name: string, id = ""): void {
  if (db.prepare("SELECT 1 FROM rate_plans WHERE lower(name) = lower(?) AND id <> ? AND removed_at IS NULL").get(name, id)) {
    throw refuse("NAME_TAKEN", `There is already a rate plan called ${name}.`, { field: "name" });
  }
}

export function cover(db: Db, planId: string, roomTypeIds: readonly string[]): void {
  db.prepare("DELETE FROM rate_plan_types WHERE rate_plan_id = ?").run(planId);
  const add = db.prepare("INSERT OR IGNORE INTO rate_plan_types (rate_plan_id, room_type_id) VALUES (?, ?)");
  for (const roomTypeId of roomTypeIds) add.run(planId, roomTypeId);
}

export const setPrice = (db: Db, planId: string, from: string, price: Price) =>
  db.prepare("INSERT OR REPLACE INTO rate_plan_prices (rate_plan_id, from_night, room_type_id, price_kobo) VALUES (?, ?, ?, ?)")
    .run(planId, from, price?.roomTypeId ?? null, price?.priceKobo ?? null);

export function addPlan({ db, now, person, changed }: Making, plan: { name: string; dates: string; roomTypeIds: readonly string[]; price: Price }): string {
  const id = crypto.randomUUIDv7();
  db.prepare("INSERT INTO rate_plans (id, name, dates, is_on, created_at, created_by, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)")
    .run(id, plan.name, plan.dates, now, person.personId, now);
  cover(db, id, plan.roomTypeIds);
  setPrice(db, id, FROM_THE_START, plan.price);
  const { version, ...after } = findPlan(db, id)!;
  changed({ topic: "rates", record: "ratePlan", id, version, before: null, after, central: after });
  return id;
}

/** Makes a change to a plan and reports it. */
export function changePlan({ db, now, changed }: Pick<Context, "db" | "now" | "changed">, id: string, write: () => void): { version: number } {
  const { version: _, ...before } = findPlan(db, id)!;
  write();
  db.prepare("UPDATE rate_plans SET version = version + 1, updated_at = ? WHERE id = ?").run(now, id);
  const { version, ...after } = findPlan(db, id)!;
  changed({ topic: "rates", record: "ratePlan", id, version, before, after, central: after });
  return { version };
}

export function removePlan({ db, now, changed }: Pick<Context, "db" | "now" | "changed">, id: string): void {
  const { version, ...before } = findPlan(db, id)!;
  db.prepare("UPDATE rate_plans SET version = version + 1, updated_at = ?, removed_at = ? WHERE id = ?").run(now, now, id);
  changed({ topic: "rates", record: "ratePlan", id, version: version + 1, before, after: null, central: before });
}
