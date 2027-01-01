// What a stay costs when the guest gets another room, stays longer or leaves early.
import { addKobo, mulRate, subKobo, type Kobo } from "@hms/contract/money";
import { businessDate, checkOutDay } from "../../kernel/businessDate.ts";
import type { Db } from "../../kernel/db.ts";
import { addNights, nightsBetween } from "../../kernel/nights.ts";
import { vatOn } from "../../kernel/tax.ts";
import type { AppError, Extra } from "../../kernel/appError.ts";
import { billMoney, findFolio, foliosOf, mustBeWithinCredit } from "../finance/public.ts";
import { planPriceOn, typePriceOn } from "../property/public.ts";
import { agreedRates, type Booking, type Night } from "../reservations/public.ts";
import { readHotel } from "../settings/public.ts";

const withVat = (db: Db, { night, rateKobo }: Pick<Night, "night" | "rateKobo">): Kobo => addKobo(rateKobo, vatOn(db, rateKobo, night));

/** The stay's nights from today on, at the prices they have at check-in to a room of this type. The price of a type is its own, without a plan. */
export function nightsInType(db: Db, { nights, roomTypeId: booked }: Booking, roomTypeId: string, today: string): Night[] {
  return nights.filter(({ night }) => night >= today).map((each) => {
    const { night, rateKobo } = each;
    const own = typePriceOn(db, roomTypeId, night);
    const bookedPrice = typePriceOn(db, booked, night);
    if (own < bookedPrice) return { ...each, rateKobo: Math.min(own, rateKobo) };
    return own > bookedPrice ? { ...each, rateKobo: Math.max(own, rateKobo) } : each;
  });
}

const typeOfRoom = (db: Db, roomId: string) => db.prepare("SELECT room_type_id FROM rooms WHERE id = ?").pluck().get(roomId) as string;

/** What a guest in the house pays for a night when its room is of another type: at least the price of a dearer one, and no less in a cheaper one. */
function rateIn(db: Db, { night, roomTypeId, rateKobo }: Pick<Night, "night" | "roomTypeId" | "rateKobo">, newTypeId: string): Kobo {
  const price = typePriceOn(db, newTypeId, night);
  return price > typePriceOn(db, roomTypeId, night) ? Math.max(price, rateKobo) : rateKobo;
}

/** The nights from today on after a move to this room. Someone who agreed to change rooms keeps that plan if the room is tonight's. */
export function nightsAfterMove(db: Db, { nights }: Booking, roomId: string, today: string): Night[] {
  const left = nights.filter(({ night }) => night >= today);
  if (left[0]?.roomId === roomId) return left;
  const roomTypeId = typeOfRoom(db, roomId);
  return left.map((each) => ({ ...each, roomId, roomTypeId, rateKobo: rateIn(db, each, roomTypeId) }));
}

/** Gives nights these prices. A company that pays for them must still be good for it. */
export function saveRates(
  { db, refuse }: { db: Db; refuse(code: "OVER_CREDIT_LIMIT", message: string, extra?: Extra): AppError }, { id, nights }: Booking, changed: readonly Night[],
): void {
  const save = db.prepare("UPDATE room_nights SET rate_kobo = ? WHERE booking_id = ? AND night = ?");
  for (const { night, rateKobo } of changed) save.run(rateKobo, id, night);
  const before = new Map(nights.map((each) => [each.night, each]));
  for (const [folioId, theirs] of Map.groupBy(changed, ({ billFolioId }) => billFolioId)) {
    const accountId = folioId && findFolio(db, folioId)!.accountId;
    if (accountId) mustBeWithinCredit({ db, refuse }, accountId, theirs.reduce((sum, each) => sum + withVat(db, each) - withVat(db, before.get(each.night)!), 0));
  }
}

/** What the whole stay then comes to. */
export function totalWith(db: Db, { id, nights }: Booking, changed: readonly Night[]): Kobo {
  const before = new Map(nights.map((each) => [each.night, each]));
  const more = changed.map((each) => subKobo(withVat(db, each), withVat(db, before.get(each.night)!)));
  return addKobo(billMoney(db, { bookingId: id }).totalKobo, ...more);
}

/** The price of a night that is added to a stay: that night's own, in the guest's rate plan. The other answer, as in the front end, is what the last night costs: `last.rateKobo`. */
const rateOfAddedNight = (db: Db, { ratePlanId }: Booking, last: Night, night: string): Kobo => planPriceOn(db, ratePlanId, last.roomTypeId, night);

/** The stay with more nights, in the room of the last one or in another. */
export function longerStay(db: Db, booking: Booking, count: number, roomId: string | null) {
  const { id, groupId, nights, departure } = booking;
  const last = nights.at(-1)!;
  const agreed = groupId === null ? null : agreedRates(db, groupId, last.roomTypeId, nightsBetween(departure, addNights(departure, count)));
  const roomTypeId = roomId === null ? last.roomTypeId : typeOfRoom(db, roomId);
  const added = Array.from({ length: count }, (_, i) => {
    const night = addNights(departure, i);
    return { night, rateKobo: rateIn(db, { ...last, night, rateKobo: agreed?.get(night) ?? rateOfAddedNight(db, booking, last, night) }, roomTypeId) };
  });
  const addedKobo = addKobo(...added.map((each) => withVat(db, each)));
  return { added, departure: addNights(departure, count), addedKobo, totalKobo: addKobo(billMoney(db, { bookingId: id }).totalKobo, addedKobo) };
}

/**
 * What leaving now changes, or null when every night was used. The first night is always used. The fee is a share of one
 * night, and whoever would have paid for the first unused night pays it.
 */
export function earlyLeaving(db: Db, { id, nights }: Booking, now: number) {
  const unused = nights.slice(1).filter(({ night, charge }) => night >= checkOutDay(db, now) && charge === "planned");
  const [first] = unused;
  if (!first) return null;
  const netKobo = mulRate(first.rateKobo, readHotel(db).bookingPolicy.earlyPct * 100);
  const vatKobo = vatOn(db, netKobo, businessDate(db)!);
  const offKobo = addKobo(...unused.map((each) => withVat(db, each)));
  const feeKobo = addKobo(netKobo, vatKobo);
  return {
    departure: first.night, unusedNights: unused.length, offKobo, feeKobo,
    fee: { folioId: first.billFolioId ?? foliosOf(db, id)[0].id, amountKobo: netKobo, vatKobo },
    totalKobo: addKobo(billMoney(db, { bookingId: id }).totalKobo, -offKobo, feeKobo),
  };
}
