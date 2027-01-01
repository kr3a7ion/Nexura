import { z } from "zod";
import { Asked } from "../approvals/approvals.ts";
import { command } from "../command.ts";
import { COMPANY_REFUSALS, NOT_BELOW_ZERO } from "../finance/bills.ts";
import { PaymentIn } from "../finance/payments.ts";
import { GuestContact } from "../guests/guests.ts";
import { ROOM_REFUSALS } from "../property/closures.ts";
import { Id, Night, NIGHTS_AHEAD } from "../property/fields.ts";
import { ClockTime } from "../settings/hotel.ts";
import { Rooms, SOURCES } from "./fields.ts";

const Nights = z.int().min(1, "Check-out must be after check-in.").max(NIGHTS_AHEAD);
const version = z.int().positive();
const Kobo = z.int().min(0);

const PartyDetails = z.strictObject({
  adults: z.int().min(1, "At least one adult stays.").max(50),
  children: z.int().min(0).max(50).default(0),
  source: z.enum(SOURCES),
  /** When they expect to arrive, if they said so. */
  eta: z.union([z.literal(""), ClockTime]).default(""),
  requests: z.string().trim().max(500).default(""),
});

/** Refused for any booking that has begun, ended or changed meanwhile. */
const OPEN_REFUSALS = { NO_SUCH_BOOKING: 404, NOT_OPEN: 409, /** `details.current` is the booking now. */ CHANGED: 409 } as const;

const PLACING = {
  ...ROOM_REFUSALS,
  /** The rate plan is off, or a night is closed to new bookings or asks for a longer stay. */
  NOT_FOR_SALE: 409,
  /** An upgrade is a move at check-in or later. */
  WRONG_ROOM_TYPE: 422,
  /** The list of rooms starts after the first night that needs one. */
  ROOM_FOR_EACH_NIGHT: 422,
} as const;

export const NewBooking = PartyDetails.extend({
  /** The profile the desk picked. Null: found by name with phone or email, or made. */
  guestId: Id.nullable().default(null),
  guest: GuestContact,
  isVip: z.boolean().default(false),
  roomTypeId: Id,
  ratePlanId: Id,
  arrival: Night,
  nights: Nights,
  /** Empty: the room is given later. */
  rooms: Rooms.default([]),
  /** Names from the hotel's list of extras. */
  extras: z.array(z.string()).max(50).default([]),
  /** What the guest was told the whole stay costs, with tax. */
  totalKobo: Kobo,
  deposit: PaymentIn.nullable().default(null),
});

export const Booked = z.object({ bookingId: z.string(), number: z.string(), guestId: z.string() });

/** Why no booking is made, whichever screen asks for it. */
export const NEW_BOOKING_REFUSALS = {
  ...PLACING,
  NOT_SET_UP: 409,
  NO_SUCH_GUEST: 404,
  /** The name typed is not the one on the profile the desk picked. */
  OTHER_NAME: 409,
  NO_SUCH_EXTRA: 404,
  TOO_MANY_GUESTS: 422,
  PRICE_CHANGED: 409,
  DEPOSIT_TOO_HIGH: 422,
} as const;

/** The price of each night is fixed now, and later price changes do not touch it. The tax is the one in force on each night. */
export const createBooking = command({
  name: "reservations.createBooking",
  screens: ["new-reservation"],
  input: NewBooking,
  result: Booked,
  refusals: NEW_BOOKING_REFUSALS,
});

/** Who comes, when they expect to, and what they asked for. */
export const changeBooking = command({
  name: "reservations.changeBooking",
  screens: ["reservation-grid", "reservation-search", "arrivals"],
  input: PartyDetails.extend({ bookingId: Id, version }),
  result: z.object({ version: z.int() }),
  refusals: { ...OPEN_REFUSALS, TOO_MANY_GUESTS: 422 },
});

/** Nights that stay keep their price and room. Added nights are sold at today's price. A fee that is due for a late cancellation stays due. */
export const changeDates = command({
  name: "reservations.changeDates",
  needsToday: true,
  screens: ["reservation-grid", "reservation-search", "arrivals"],
  input: z.strictObject({
    bookingId: Id, version,
    arrival: Night,
    nights: Nights,
    /** What the added nights are sold on. A group's guest pays the group's price where the group still holds a room. */
    ratePlanId: Id,
    /** For the added nights. Empty: the room of the night beside them, or none if the booking has none. */
    rooms: Rooms.default([]),
    /** What the guest was told the whole stay costs now, with tax. */
    totalKobo: Kobo,
  }),
  result: z.object({ version: z.int(), totalKobo: z.int() }),
  refusals: { ...OPEN_REFUSALS, ...PLACING, /** `details.totalKobo` is the price now. */ PRICE_CHANGED: 409,
    /** A company pays for an extra, and more nights of it are too much. */ OVER_CREDIT_LIMIT: 409,
  },
});

/** The price of one night before VAT, that the desk and the guest agreed. */
const AgreedRate = z.int().positive("Enter a rate above zero.").max(10_000_000_000);

/** An agreed price for every night of a stay, higher or lower. It always needs a yes, and until then the old price holds. */
export const changeRate = command({
  name: "reservations.changeRate",
  screens: ["new-reservation", "reservation-search", "arrivals", "check-in", "walk-in", "folio"],
  input: z.strictObject({
    bookingId: Id,
    rateKobo: AgreedRate,
    /** What all nights then come to with VAT, as told to who pays. reservations.rateQuote gives it. */
    totalKobo: Kobo,
    reason: z.string().trim().min(3, "Say why.").max(200),
  }),
  result: Asked,
  refusals: {
    NO_SUCH_BOOKING: 404, NOT_OPEN: 409, ...COMPANY_REFUSALS, ...NOT_BELOW_ZERO,
    SAME_RATE: 422, /** `details.totalKobo` */ PRICE_CHANGED: 409, /** A night on it needs a credit note first. */ ON_AN_INVOICE: 409,
  },
});

/** Gives a booking its room, or another one. */
export const assignRoom = command({
  name: "reservations.assignRoom",
  screens: ["room-assignment", "reservation-grid", "arrivals"],
  input: z.strictObject({ bookingId: Id, version, rooms: Rooms.min(1, "Choose a room.") }),
  result: z.object({ version: z.int() }),
  refusals: { ...OPEN_REFUSALS, ...PLACING },
});

/** Exchanges the rooms of two bookings of the same type. */
export const swapRooms = command({
  name: "reservations.swapRooms",
  screens: ["room-assignment", "reservation-grid", "arrivals"],
  input: z.strictObject({ bookings: z.tuple([z.strictObject({ bookingId: Id, version }), z.strictObject({ bookingId: Id, version })]) })
    .refine(({ bookings: [one, other] }) => one.bookingId !== other.bookingId, { path: ["bookings"], message: "Choose two different bookings." }),
  result: z.object({ versions: z.tuple([z.int(), z.int()]) }),
  refusals: { ...OPEN_REFUSALS, ...ROOM_REFUSALS, WRONG_ROOM_TYPE: 422 },
});

const Ending = z.strictObject({
  bookingId: Id,
  reason: z.string().trim().min(3, "Say why.").max(200),
  /** What the guest was told the hotel keeps. reservations.endQuote gives it. */
  keptKobo: Kobo,
  /** What the group or company that owes the fee was told goes on its bill. From endQuote too. */
  billedKobo: Kobo.default(0),
});
const Ended = z.object({ keptKobo: z.int(), billedKobo: z.int(), /** Stays on the bill until a refund is approved. */ owedBackKobo: z.int() });

/** A guest pays a fee only from what was paid. A group or company that pays for the room is billed for all of it. */
export const cancelBooking = command({
  name: "reservations.cancelBooking",
  needsToday: true,
  screens: ["cancellation", "reservation-search", "arrivals"],
  input: Ending,
  result: Ended,
  refusals: { NO_SUCH_BOOKING: 404, NOT_OPEN: 409, /** `details` has what `keptKobo` and `billedKobo` would be now. */ FEE_CHANGED: 409 },
});

export const markNoShow = command({
  name: "reservations.markNoShow",
  needsToday: true,
  screens: ["cancellation", "arrivals"],
  input: Ending,
  result: Ended,
  refusals: { NO_SUCH_BOOKING: 404, NOT_OPEN: 409, FEE_CHANGED: 409, NOT_DUE: 422 },
});
