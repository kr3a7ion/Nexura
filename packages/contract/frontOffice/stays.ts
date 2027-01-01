import { z } from "zod";
import { command } from "../command.ts";
import { COMPANY_REFUSALS } from "../finance/bills.ts";
import { PaymentIn } from "../finance/payments.ts";
import { GuestContact, IdCard } from "../guests/guests.ts";
import { ROOM_REFUSALS } from "../property/closures.ts";
import { Id } from "../property/fields.ts";
import { NEW_BOOKING_REFUSALS, NewBooking } from "../reservations/bookings.ts";
import { KeyChoice } from "../security/keys.ts";
import { ClockTime } from "../settings/hotel.ts";
import { SIGNED_REFUSALS, SignedBy } from "../signature/signing.ts";

const version = z.int().positive();
const Kobo = z.int().min(0);
const Reason = z.string().trim().min(3, "Say why.").max(200);

/** What the desk does at the same moment, for a booked guest and for one who walks in. */
const LettingIn = {
  roomId: Id,
  idCard: IdCard,
  payments: z.array(PaymentIn).max(5).default([]),
  keys: KeyChoice.prefault({}),
  signature: SignedBy,
};

/** The room can't be given now. Its nights may be free. */
const ROOM_NOW = { /** Someone is still in it. */ ROOM_OCCUPIED: 409, /** It is dirty, or being cleaned. */ ROOM_NOT_CLEAN: 409 } as const;
const LET_IN_REFUSALS = { ...ROOM_NOW, ...SIGNED_REFUSALS, ID_EXPIRED: 422, TOO_MANY_GUESTS: 422, PRICE_CHANGED: 409, TOO_MUCH: 422 } as const;
/** `details.current` is the booking now. */
const STAY_REFUSALS = { NO_SUCH_BOOKING: 404, NOT_IN_HOUSE: 409, CHANGED: 409 } as const;

const LetIn = z.object({ version: z.int(), receiptId: z.string().nullable(), receiptNumber: z.string().nullable() });

/**
 * In a better room the stay costs at least its price, whoever pays, and in a lower one at most its price. Giving a better
 * room for less is an agreed rate: reservations.changeRate asks for the yes.
 */
export const checkIn = command({
  name: "frontOffice.checkIn",
  needsToday: true,
  screens: ["check-in"],
  input: z.strictObject({
    bookingId: Id, version,
    /** What the guest gave now replaces what is on the profile. What is empty changes nothing. */
    guest: GuestContact,
    adults: z.int().min(1, "At least one adult stays.").max(50),
    children: z.int().min(0).max(50).default(0),
    ...LettingIn,
    /** Needed when the room is of a lower type than was booked. */
    lowerRoomReason: z.string().trim().max(200).default(""),
    /** What the guest was told the whole stay costs in this room, with tax. frontOffice.roomsFor gives it. */
    totalKobo: Kobo,
  }),
  result: LetIn,
  refusals: {
    ...STAY_REFUSALS, ...ROOM_REFUSALS, ...LET_IN_REFUSALS,
    ...COMPANY_REFUSALS,
    /** The guest is in, has left, or is not coming. */ NOT_ARRIVING: 409,
    NOT_DUE: 422, NO_SUCH_GUEST: 404, OTHER_NAME: 409, REASON_NEEDED: 422,
    /** `details.dueKobo` is what the guest still pays before getting keys. */ DEPOSIT_DUE: 409,
  },
});

/** A booking from today, and its check-in, in one step. */
export const walkIn = command({
  name: "frontOffice.walkIn",
  needsToday: true,
  screens: ["walk-in"],
  input: NewBooking.omit({ arrival: true, rooms: true, deposit: true, source: true, eta: true }).extend(LettingIn),
  result: LetIn.extend({ bookingId: z.string(), number: z.string(), guestId: z.string() }),
  refusals: { ...NEW_BOOKING_REFUSALS, ...LET_IN_REFUSALS },
});

/** Ends the stay and its keys, and the room goes to Housekeeping. Nothing may be owed on the guest's own bill. */
export const checkOut = command({
  name: "frontOffice.checkOut",
  needsToday: true,
  screens: ["check-out", "departures"],
  input: z.strictObject({
    bookingId: Id,
    /** Why the guest does not pay for nights after the day they were due to leave. The audit log keeps it. */
    overdueReason: z.union([z.literal(""), Reason]).default(""),
  }),
  result: z.object({ /** What the guest paid too much. It stays on the bill until a refund is approved. */ owedBackKobo: z.int(), /** Laundry that is not back yet, and not on the bill. Tell the guest. */ openLaundry: z.array(z.object({ requestId: z.string(), number: z.string(), totalKobo: z.int() })) }),
  refusals: {
    NO_SUCH_BOOKING: 404, NOT_IN_HOUSE: 409,
    /** Unused nights are left. frontOffice.leaveEarly takes them off first. */ EARLY: 409,
    /** The guest stayed longer than booked. `details.nights` is how many nights are not on the bill. Extend, or say why. */ OVERDUE: 409,
    /** `details.dueKobo`. Take the money, or bill a company. */ OWED: 409,
  },
});

/** Takes off the nights the guest will not use, and adds the hotel's fee. Check-out follows. */
export const leaveEarly = command({
  name: "frontOffice.leaveEarly",
  needsToday: true,
  screens: ["check-out", "in-house-guests"],
  input: z.strictObject({ bookingId: Id, version, reason: Reason, /** From frontOffice.earlyQuote. */ totalKobo: Kobo }),
  result: z.object({ version: z.int() }),
  refusals: { ...STAY_REFUSALS, /** Every night was used. */ NOT_EARLY: 409, PRICE_CHANGED: 409 },
});

/** Adds nights at the price of the last one, or of the new room if its type is dearer. */
export const extendStay = command({
  name: "frontOffice.extendStay",
  needsToday: true,
  screens: ["check-out", "in-house-guests"],
  input: z.strictObject({
    bookingId: Id, version,
    nights: z.int().min(1, "Extend by 1 to 30 nights.").max(30, "Extend by 1 to 30 nights."),
    /** Null: the same room. Another one means that the guest moves on the day they would have left. */
    roomId: Id.nullable().default(null),
    /** From frontOffice.extendQuote. */
    totalKobo: Kobo,
  }),
  result: z.object({ version: z.int() }),
  refusals: { ...STAY_REFUSALS, ...ROOM_REFUSALS, PRICE_CHANGED: 409 },
});

/** The price stays, except that a room of a dearer type costs at least its own price from tonight on. The old keys end, and the guest gets as many new ones. */
export const moveRoom = command({
  name: "frontOffice.moveRoom",
  needsToday: true,
  screens: ["in-house-guests", "room-assignment"],
  input: z.strictObject({ bookingId: Id, version, roomId: Id, reason: Reason, /** What the guest was told the whole stay then costs. From frontOffice.roomsFor. */ totalKobo: Kobo }),
  result: z.object({ version: z.int() }),
  refusals: { ...STAY_REFUSALS, ...ROOM_REFUSALS, ...ROOM_NOW, ...COMPANY_REFUSALS, PRICE_CHANGED: 409, SAME_ROOM: 422, TOO_MANY_GUESTS: 422 },
});

/** Lets a guest leave later on the day of departure. What it costs is an ordinary charge. */
export const setLateCheckout = command({
  name: "frontOffice.setLateCheckout",
  needsToday: true,
  screens: ["departures", "check-out", "in-house-guests"],
  input: z.strictObject({ bookingId: Id, version, leavesBy: ClockTime }),
  result: z.object({ version: z.int() }),
  refusals: { ...STAY_REFUSALS, /** Before the hotel's own check-out time. */ TOO_SOON: 422 },
});

/** Something the next person at the desk should know. */
export const addStayNote = command({
  name: "frontOffice.addStayNote",
  screens: ["arrivals", "check-in", "check-out", "in-house-guests", "departures"],
  input: z.strictObject({ bookingId: Id, text: z.string().trim().min(1, "Write the note first.").max(500) }),
  result: z.object({}),
  refusals: { NO_SUCH_BOOKING: 404 },
});
