import type { Kobo } from "@hms/contract/money";
import { LOWEST_PRICE } from "@hms/contract/property/fields";
import { vatOn } from "../../kernel/tax.ts";
import type { Db } from "../../kernel/db.ts";
import { addNights, sayNight } from "../../kernel/nights.ts";

/** `price` × `share` ÷ `whole`, to the whole naira, and never below the lowest price. In big numbers, because the product is too long for a common one. */
export function inRatio(price: Kobo, share: Kobo, whole: Kobo): Kobo {
  const half = BigInt(whole) * 50n;
  const naira = Number((BigInt(price) * BigInt(share) + half) / (half * 2n));
  return Math.max(LOWEST_PRICE, naira * 100);
}

/** The price of a room type itself, without a plan. */
export const typePriceOn = (db: Db, roomTypeId: string, night: string): Kobo => db.prepare(`
  SELECT price_kobo FROM room_type_prices WHERE room_type_id = ? AND from_night <= ? ORDER BY from_night DESC LIMIT 1`).pluck().get(roomTypeId, night) as Kobo;

type Price = { roomTypeId: string; priceKobo: Kobo } | { roomTypeId: null; priceKobo: null };

/** The first price of a type or a plan has no start. */
export const FROM_THE_START = "2000-01-01";

/** Finds prices for one plan. */
export function createPriceList(db: Db, ratePlanId: string) {
  const ofPlan = db.prepare(`
    SELECT room_type_id AS roomTypeId, price_kobo AS priceKobo FROM rate_plan_prices
    WHERE rate_plan_id = ? AND from_night <= ? ORDER BY from_night DESC LIMIT 1`);
  const ofNight = db.prepare("SELECT price_kobo FROM rate_days WHERE rate_plan_id = ? AND room_type_id = ? AND night = ?").pluck();

  /** What the plan charges, without a price set for the one night. */
  function planPrice(roomTypeId: string, night: string): Kobo {
    const own = typePriceOn(db, roomTypeId, night);
    const plan = ofPlan.get(ratePlanId, night) as Price;
    if (plan.roomTypeId === null) return own;
    if (plan.roomTypeId === roomTypeId) return plan.priceKobo;
    return inRatio(plan.priceKobo, own, typePriceOn(db, plan.roomTypeId, night));
  }

  return (roomTypeId: string, night: string): { priceKobo: Kobo; isOwnPrice: boolean } => {
    const own = ofNight.get(ratePlanId, roomTypeId, night) as Kobo | undefined;
    return own === undefined ? { priceKobo: planPrice(roomTypeId, night), isOwnPrice: false } : { priceKobo: own, isOwnPrice: true };
  };
}

/** The price of a plan for one night, also when the plan is no longer sold. */
export const planPriceOn = (db: Db, ratePlanId: string, roomTypeId: string, night: string): Kobo =>
  createPriceList(db, ratePlanId)(roomTypeId, night).priceKobo;

export interface NightRule {
  isClosed: boolean;
  minNights: number;
}

export function rulesOn(db: Db, roomTypeId: string, night: string): NightRule {
  const row = db.prepare("SELECT is_closed, min_nights FROM night_rules WHERE room_type_id = ? AND night = ?").raw()
    .get(roomTypeId, night) as [0 | 1, number] | undefined;
  return { isClosed: row?.[0] === 1, minNights: row?.[1] ?? 1 };
}

export interface Quote {
  nights: { night: string; rateKobo: Kobo; vatKobo: Kobo }[];
  /** Why it can't be sold like this, or null. */
  problem: string | null;
}

/** Why a stay of this length may not include these nights, or null. */
export function shortStayProblem(db: Db, roomTypeId: string, nights: readonly string[], length: number): string | null {
  for (const night of nights) {
    const { minNights } = rulesOn(db, roomTypeId, night);
    if (length < minNights) return `A stay over ${sayNight(night)} must be at least ${minNights} nights.`;
  }
  return null;
}

/** Why these nights can't be sold as part of a stay of this length, or null. */
export function saleProblem(db: Db, roomTypeId: string, nights: readonly string[], length: number): string | null {
  const closed = nights.find((night) => rulesOn(db, roomTypeId, night).isClosed);
  return closed ? `The night of ${sayNight(closed)} is closed to new bookings.` : shortStayProblem(db, roomTypeId, nights, length);
}

/**
 * The price and VAT of each night of a stay. Each night has the price and the tax of its own date.
 * `held` are nights the guest already has: a rule made later does not touch them.
 */
export function quoteStay(
  db: Db, stay: { ratePlanId: string; roomTypeId: string; from: string; nights: number }, held: readonly string[] = [],
): Quote {
  const { ratePlanId, roomTypeId, from, nights } = stay;
  const sold = db.prepare(`
    SELECT 1 FROM rate_plans p JOIN rate_plan_types t ON t.rate_plan_id = p.id
    WHERE p.id = ? AND t.room_type_id = ? AND p.is_on = 1 AND p.removed_at IS NULL`).get(ratePlanId, roomTypeId);
  if (!sold) return { nights: [], problem: "This rate plan is off, or does not cover that room type." };

  const price = createPriceList(db, ratePlanId);
  const all = Array.from({ length: nights }, (_, i) => addNights(from, i));
  return {
    nights: all.map((night) => {
      const { priceKobo } = price(roomTypeId, night);
      return { night, rateKobo: priceKobo, vatKobo: vatOn(db, priceKobo, night) };
    }),
    problem: saleProblem(db, roomTypeId, all.filter((night) => !held.includes(night)), nights),
  };
}
