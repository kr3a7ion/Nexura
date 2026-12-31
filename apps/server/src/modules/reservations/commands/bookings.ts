import crypto from "node:crypto";
import { addKobo, formatNaira, type Kobo } from "@hms/contract/money";
import * as contract from "@hms/contract/reservations/bookings";
import type { Rooms } from "@hms/contract/reservations/fields";
import type { AppError, Extra } from "../../../kernel/appError.ts";
import { workingDay } from "../../../kernel/businessDate.ts";
import type { Db } from "../../../kernel/db.ts";
import { addNights, nightsBetween, sayNight } from "../../../kernel/nights.ts";
import { nextNumber } from "../../../kernel/numbers.ts";
import { dropNights, giveRoom, holdNights, swapRooms as swapNights } from "../../../kernel/roomNights.ts";
import { handle } from "../../../runner/handler.ts";
import { openFolio, takePayment } from "../../finance/public.ts";
import { recordGuest } from "../../guests/public.ts";
import { findType, quoteStay, shortStayProblem } from "../../property/public.ts";
import { readHotel } from "../../settings/public.ts";
import { changeBooking as change, extrasOf, getCurrentBooking, moneyOf, reportBooking, type Booking } from "../bookings.ts";
import { lateRateAfterMove } from "../endings.ts";

type Refusing<Code extends string> = { db: Db; refuse(code: Code, message: string, extra?: Extra): AppError };

function mustFitIn({ db, refuse }: Refusing<"TOO_MANY_GUESTS">, roomTypeId: string, { adults, children }: { adults: number; children: number }): void {
  const type = findType(db, roomTypeId);
  if (type && adults + children > type.maxGuests) {
    throw refuse("TOO_MANY_GUESTS", `A ${type.name} room takes up to ${type.maxGuests} guests. Choose a bigger room, or make a second booking.`, { field: "adults" });
  }
}

function mustCost({ refuse }: Pick<Refusing<"PRICE_CHANGED">, "refuse">, totalKobo: Kobo, told: Kobo): void {
  if (totalKobo === told) return;
  throw refuse("PRICE_CHANGED", `The stay now costs ${formatNaira(totalKobo)}. Tell the guest first.`, { details: { totalKobo } });
}

/** Says which room a night is in, from a list the desk sent. Each room must be of the type booked. */
function roomFinder({ db, refuse }: Refusing<"NO_SUCH_ROOM" | "WRONG_ROOM_TYPE" | "ROOM_FOR_EACH_NIGHT">, rooms: Rooms, roomTypeId: string) {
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

const createBooking = handle(contract.createBooking, (input, context) => {
  const { db, now, person, refuse } = context;
  const { roomTypeId, ratePlanId, arrival, rooms, adults, children, source, eta, requests, deposit } = input;
  const hotel = readHotel(db);
  if (hotel.setUpAt === null) throw refuse("NOT_SET_UP", "Finish setting up the hotel first.");
  mustFitIn(context, roomTypeId, input);
  const quote = quoteStay(db, { ratePlanId, roomTypeId, from: arrival, nights: input.nights });
  if (quote.problem) throw refuse("NOT_FOR_SALE", quote.problem);
  const extras = input.extras.map((name) => {
    const extra = hotel.extras.find((each) => each.name === name);
    if (!extra) throw refuse("NO_SUCH_EXTRA", `${name} is no longer on the list of extras.`, { field: "extras" });
    return extra;
  });
  const roomOn = roomFinder(context, rooms, roomTypeId);

  const guestId = recordGuest(context, input.guestId, input.guest, input.isVip);
  const id = crypto.randomUUIDv7();
  const n = nextNumber(db, "booking");
  const departure = addNights(arrival, input.nights);
  db.prepare(`
    INSERT INTO bookings (id, number, guest_id, status, room_type_id, rate_plan_id, arrival, departure, adults, children, source, eta, requests,
                          created_at, created_by, updated_at)
    VALUES (@id, @number, @guestId, 'confirmed', @roomTypeId, @ratePlanId, @arrival, @departure, @adults, @children, @source, @eta, @requests,
            @now, @by, @now)`)
    .run({ id, number: `BK-${n}`, guestId, roomTypeId, ratePlanId, arrival, departure, adults, children, source, eta, requests, now, by: person.personId });
  holdNights({ db, today: workingDay(db, now), refuse }, {
    bookingId: id, roomTypeId,
    nights: quote.nights.map(({ night, rateKobo }) => ({ night, rateKobo, roomId: rooms.length > 0 ? roomOn(night) : null })),
  });
  const addExtra = db.prepare("INSERT INTO booking_extras (booking_id, position, name, price_kobo, per) VALUES (?, ?, ?, ?, ?)");
  extras.forEach(({ name, priceKobo, per }, i) => addExtra.run(id, i, name, priceKobo, per));

  const folioId = openFolio(context, id, `FO-${n}`);
  const { totalKobo } = moneyOf(db, reportBooking(context, id, null));
  mustCost(context, totalKobo, input.totalKobo);
  if (deposit) {
    if (deposit.amountKobo > totalKobo) throw refuse("DEPOSIT_TOO_HIGH", `Enter up to ${formatNaira(totalKobo)}, the whole stay.`, { field: "deposit.amountKobo" });
    takePayment(context, folioId, deposit);
  }
  return { bookingId: id, number: `BK-${n}`, guestId };
});

const changeBooking = handle(contract.changeBooking, (input, context) => {
  const booking = getCurrentBooking(context, input);
  mustFitIn(context, booking.roomTypeId, input);
  const { bookingId, adults, children, source, eta, requests } = input;
  const { version } = change(context, booking, () => context.db.prepare(`
    UPDATE bookings SET adults = ?, children = ?, source = ?, eta = ?, requests = ? WHERE id = ?`).run(adults, children, source, eta, requests, bookingId));
  return { version };
});

const changeDates = handle(contract.changeDates, (input, context) => {
  const { db, now, refuse } = context;
  const { bookingId, arrival, ratePlanId, rooms } = input;
  const booking = getCurrentBooking(context, input);
  const { roomTypeId, nights: held } = booking;
  const departure = addNights(arrival, input.nights);
  const isHeld = (night: string) => held.some((each) => each.night === night);
  const wanted = nightsBetween(arrival, departure);
  const added = wanted.filter((night) => !isHeld(night));
  // Otherwise a guest could book three nights, and then keep one.
  const tooShort = wanted.length < held.length ? shortStayProblem(db, roomTypeId, wanted, wanted.length) : null;
  if (tooShort) throw refuse("NOT_FOR_SALE", tooShort);

  const after = change(context, booking, () => {
    dropNights(db, bookingId, booking.arrival, arrival);
    dropNights(db, bookingId, departure);
    db.prepare("UPDATE bookings SET arrival = ?, departure = ?, late_rate_kobo = ? WHERE id = ?")
      .run(arrival, departure, lateRateAfterMove(db, booking, now), bookingId);
    if (added.length === 0) return;

    const quote = quoteStay(db, { ratePlanId, roomTypeId, from: arrival, nights: input.nights }, held.map(({ night }) => night));
    if (quote.problem) throw refuse("NOT_FOR_SALE", quote.problem);
    const [first, last] = [held[0]!, held.at(-1)!];
    if (rooms.length > 0 && first.roomId === null && added.length < input.nights) {
      throw refuse("NOT_ONE_ROOM", "Give the booking a room for the nights it has first.");
    }
    const roomOn = roomFinder(context, rooms, roomTypeId);
    const beside = (night: string) => (night < first.night ? first.roomId : last.roomId);
    holdNights({ db, today: workingDay(db, now), refuse }, {
      bookingId, roomTypeId,
      nights: quote.nights.filter(({ night }) => !isHeld(night))
        .map(({ night, rateKobo }) => ({ night, rateKobo, roomId: rooms.length > 0 ? roomOn(night) : beside(night) })),
    });
    db.prepare("UPDATE bookings SET rate_plan_id = ? WHERE id = ?").run(ratePlanId, bookingId);
  });
  const { totalKobo } = moneyOf(db, after);
  mustCost(context, totalKobo, input.totalKobo);
  return { version: after.version, totalKobo };
});

const assignRoom = handle(contract.assignRoom, (input, context) => {
  const { db, now, refuse } = context;
  const booking = getCurrentBooking(context, input);
  const roomOn = roomFinder(context, input.rooms, booking.roomTypeId);
  const { version } = change(context, booking, () => giveRoom({ db, today: workingDay(db, now), refuse }, booking.id, roomOn));
  return { version };
});

const swapRooms = handle(contract.swapRooms, ({ bookings }, context) => {
  const { db, now, refuse } = context;
  const [one, other] = bookings.map((each) => getCurrentBooking(context, each)) as [Booking, Booking];
  if (one.roomTypeId !== other.roomTypeId) throw refuse("WRONG_ROOM_TYPE", "These guests booked different types of room.");
  const first = change(context, one, () => swapNights({ db, today: workingDay(db, now), refuse }, one.id, other.id));
  const second = change(context, other, () => {});
  return { versions: [first.version, second.version] as [number, number] };
});

export const bookingHandlers = [createBooking, changeBooking, changeDates, assignRoom, swapRooms];
