// A new booking, from any screen that makes one.
import type { Extra as ExtraForSale } from "@hms/contract/settings/hotel";
import crypto from "node:crypto";
import { formatNaira, type Kobo } from "@hms/contract/money";
import type { NEW_BOOKING_REFUSALS, NewBooking } from "@hms/contract/reservations/bookings";
import type { Rooms } from "@hms/contract/reservations/fields";
import type { z } from "zod";
import type { AppError, Extra } from "../../kernel/appError.ts";
import { workingDay } from "../../kernel/businessDate.ts";
import type { Db } from "../../kernel/db.ts";
import { addNights, sayNight } from "../../kernel/nights.ts";
import { nextNumber } from "../../kernel/numbers.ts";
import { holdNights } from "../../kernel/roomNights.ts";
import type { Context } from "../../runner/handler.ts";
import { billMoney, groupFolioOf, openFolio, takePayment } from "../finance/public.ts";
import { recordGuest } from "../guests/public.ts";
import { findType, type Quote } from "../property/public.ts";
import { readHotel } from "../settings/public.ts";
import { reportBooking } from "./bookings.ts";

type Refusing<Code extends string> = { db: Db; refuse(code: Code, message: string, extra?: Extra): AppError };

/** Until then prices, terms and the business date may still change. */
export function mustBeSetUp({ db, refuse }: Refusing<"NOT_SET_UP">) {
  const hotel = readHotel(db);
  if (hotel.setUpAt === null) throw refuse("NOT_SET_UP", "Finish setting up the hotel first.");
  return hotel;
}

export function mustFitIn({ db, refuse }: Refusing<"TOO_MANY_GUESTS">, roomTypeId: string, { adults, children }: { adults: number; children: number }): void {
  const type = findType(db, roomTypeId);
  if (type && adults + children > type.maxGuests) {
    throw refuse("TOO_MANY_GUESTS", `A ${type.name} room takes up to ${type.maxGuests} guests. Choose a bigger room, or make a second booking.`, { field: "adults" });
  }
}

export function mustCost({ refuse }: Pick<Refusing<"PRICE_CHANGED">, "refuse">, totalKobo: Kobo, told: Kobo): void {
  if (totalKobo === told) return;
  throw refuse("PRICE_CHANGED", `The stay now costs ${formatNaira(totalKobo)}. Tell the guest first.`, { details: { totalKobo } });
}

/** The extras a guest chose, from the hotel's list. */
export const findExtras = ({ refuse }: Pick<Refusing<"NO_SUCH_EXTRA">, "refuse">, forSale: readonly ExtraForSale[], names: readonly string[]): ExtraForSale[] =>
  names.map((name) => {
    const extra = forSale.find((each) => each.name === name);
    if (!extra) throw refuse("NO_SUCH_EXTRA", `${name} is no longer on the list of extras.`, { field: "extras" });
    return extra;
  });

/** Says which room a night is in, from a list the desk sent. Each room must be of the type booked. */
export function roomFinder({ db, refuse }: Refusing<"NO_SUCH_ROOM" | "WRONG_ROOM_TYPE" | "ROOM_FOR_EACH_NIGHT">, rooms: Rooms, roomTypeId: string) {
  for (const { roomId } of rooms) {
    const room = db.prepare("SELECT number, room_type_id AS typeId FROM rooms WHERE id = ? AND removed_at IS NULL").get(roomId) as
      { number: string; typeId: string } | undefined;
    if (!room) throw refuse("NO_SUCH_ROOM", "There is no such room.");
    if (room.typeId !== roomTypeId) throw refuse("WRONG_ROOM_TYPE", `Room ${room.number} is not of the type that was booked.`);
  }
  return (night: string): string => {
    const room = rooms.findLast(({ from }) => from <= night);
    if (!room) throw refuse("ROOM_FOR_EACH_NIGHT", `Choose a room for ${sayNight(night)} too.`);
    return room.roomId;
  };
}

/**
 * Makes a booking with its nights, bill and deposit. Whichever screen it comes from, it goes through here, so
 * the price told, the number of guests, the profile and the rooms are always checked the same way.
 * `paidNights` are the nights that go on the bill of the group it belongs to.
 */
export function placeBooking(context: Context<typeof NEW_BOOKING_REFUSALS>, input: z.output<typeof NewBooking>, quote: Quote, group: { id: string; paidNights: readonly string[] } | null) {
  const { db, now, person, refuse } = context;
  const { roomTypeId, ratePlanId, arrival, rooms, adults, children, source, eta, requests, deposit } = input;
  const hotel = mustBeSetUp(context);
  mustFitIn(context, roomTypeId, input);
  if (quote.problem) throw refuse("NOT_FOR_SALE", quote.problem);
  const extras = findExtras(context, hotel.extras, input.extras);
  const roomOn = roomFinder(context, rooms, roomTypeId);

  const guestId = recordGuest(context, input.guestId, input.guest, input.isVip);
  const id = crypto.randomUUIDv7();
  const { text: n } = nextNumber(db, "booking");
  const departure = addNights(arrival, input.nights);
  db.prepare(`
    INSERT INTO bookings (id, number, guest_id, group_id, status, room_type_id, rate_plan_id, arrival, departure, adults, children, source, eta, requests,
                          created_at, created_by, updated_at)
    VALUES (@id, @number, @guestId, @groupId, 'confirmed', @roomTypeId, @ratePlanId, @arrival, @departure, @adults, @children, @source, @eta, @requests,
            @now, @by, @now)`)
    .run({ id, number: `BK-${n}`, guestId, groupId: group?.id ?? null, roomTypeId, ratePlanId, arrival, departure, adults, children, source, eta, requests, now, by: person.personId });
  const groupFolioId = group && groupFolioOf(db, group.id).id;
  holdNights({ db, today: workingDay(db, now), refuse }, {
    bookingId: id, roomTypeId,
    nights: quote.nights.map(({ night, rateKobo }) => ({
      night, rateKobo, roomId: rooms.length > 0 ? roomOn(night) : null, billFolioId: group?.paidNights.includes(night) ? groupFolioId : null,
    })),
  });
  const addExtra = db.prepare("INSERT INTO booking_extras (booking_id, position, name, price_kobo, per) VALUES (?, ?, ?, ?, ?)");
  extras.forEach(({ name, priceKobo, per }, i) => addExtra.run(id, i, name, priceKobo, per));

  const folio = openFolio(context, { bookingId: id, number: `FO-${n}` });
  reportBooking(context, id, null);
  mustCost(context, billMoney(db, { bookingId: id }).totalKobo, input.totalKobo);
  if (deposit) {
    const { dueKobo } = billMoney(db, { folioId: folio.id });
    if (deposit.amountKobo > dueKobo) throw refuse("DEPOSIT_TOO_HIGH", `Enter up to ${formatNaira(dueKobo)}, all that is on the guest's own bill.`, { field: "deposit.amountKobo" });
    takePayment(context, folio, [deposit]);
  }
  return { bookingId: id, number: `BK-${n}`, guestId };
}
