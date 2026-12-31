// A group, the rooms held for it, and its own bill.
import { z } from "zod";
import { command } from "../command.ts";
import { Email, Phone } from "../contact.ts";
import { PAYMENT_METHODS, PaymentIn } from "../finance/payments.ts";
import { Id, Night, NIGHTS_AHEAD } from "../property/fields.ts";
import { PAGE, pageOf, read } from "../read.ts";
import { Booked, NEW_BOOKING_REFUSALS, NewBooking } from "./bookings.ts";
import { BookingSummary } from "./reads.ts";

export const GROUP_KINDS = ["Corporate", "Wedding", "Conference", "Government", "Tour Group", "Other"] as const;
export const GROUP_STAGES = ["tentative", "contracted", "confirmed"] as const;
/** What a screen shows. A group is active and then departed by its dates. */
export const GROUP_STATUSES = [...GROUP_STAGES, "active", "departed", "cancelled"] as const;
export const CONTRACTS = ["none", "sent", "signed"] as const;
export const ROOM_PAYERS = ["group", "guests"] as const;

const Details = z.strictObject({
  name: z.string().trim().min(1, "Name the group.").max(120),
  kind: z.enum(GROUP_KINDS).default("Other"),
  organizer: z.string().trim().max(120).default(""),
  phone: Phone,
  email: Email,
  notes: z.string().trim().max(1000).default(""),
  stage: z.enum(GROUP_STAGES).default("tentative"),
  contract: z.enum(CONTRACTS).default("none"),
  /** Whose bill the rooms go on. */
  roomsPaidBy: z.enum(ROOM_PAYERS).default("group"),
  /** The share of the rooms' price asked for up front. */
  depositPct: z.int().min(0).max(100).default(30),
});

const Block = z.strictObject({
  arrival: Night,
  nights: z.int().min(1, "Departure must be after arrival.").max(NIGHTS_AHEAD),
  ratePlanId: Id,
  /** The same number on every night. */
  rooms: z.array(z.strictObject({ roomTypeId: Id, rooms: z.int().min(1).max(1000) })).min(1, "Choose at least one room.").max(200)
    .refine((rooms) => new Set(rooms.map(({ roomTypeId }) => roomTypeId)).size === rooms.length, "List each room type once."),
  /** The last day the rooms are held. The next working day, those nobody has taken go on sale. */
  cutoff: Night,
  /** What the organizer was told all these rooms cost, with tax. */
  totalKobo: z.int().min(0),
});

const BLOCK_REFUSALS = {
  NO_SUCH_ROOM_TYPE: 404,
  /** `details.nights` names the nights. The message says how many rooms there are. */
  NO_ROOM_LEFT: 409,
  NOT_FOR_SALE: 409,
  /** `details.totalKobo` is the price now. */
  PRICE_CHANGED: 409,
  IN_THE_PAST: 422,
  TOO_FAR_AHEAD: 422,
  /** The cut-off is before today or after the day of arrival. */
  WRONG_CUTOFF: 422,
} as const;

const which = { groupId: Id, version: z.int().positive() };
/** `CHANGED`: `details.current` is the group now. `NOT_OPEN`: it was cancelled. */
const GROUP_REFUSALS = { NO_SUCH_GROUP: 404, NOT_OPEN: 409, CHANGED: 409 } as const;
const Version = z.object({ version: z.int() });

/** Holds rooms for a group and opens its bill. Their price is fixed now. */
export const holdGroup = command({
  name: "reservations.holdGroup",
  screens: ["group-bookings", "availability-board"],
  input: Details.extend(Block.shape),
  result: z.object({ groupId: z.string(), number: z.string() }),
  refusals: { ...BLOCK_REFUSALS, NOT_SET_UP: 409 },
});

/** Everything but the rooms. */
export const changeGroup = command({
  name: "reservations.changeGroup",
  screens: ["group-bookings"],
  input: Details.extend(which),
  result: Version,
  refusals: GROUP_REFUSALS,
});

/**
 * Other days, numbers, rate plan or cut-off, until the group arrives. Nights still held keep their price, and the
 * rest get today's. After a release this holds rooms again. Guests who are booked keep their own days.
 */
export const changeGroupRooms = command({
  name: "reservations.changeGroupRooms",
  screens: ["group-bookings"],
  input: Block.extend(which),
  result: Version,
  refusals: { ...GROUP_REFUSALS, ...BLOCK_REFUSALS, /** The group is already here, or has been. */ HAS_ARRIVED: 409 },
});

/**
 * Books one of the group's guests: a booking like any other, with its own bill. It takes a held room and its agreed
 * price while there is one, and otherwise is an ordinary sale on the group's rate plan. groupQuote gives the total.
 */
export const pickUpGroupRoom = command({
  name: "reservations.pickUpGroupRoom",
  screens: ["group-bookings"],
  input: NewBooking.omit({ ratePlanId: true }).extend({ groupId: Id }),
  result: Booked,
  refusals: { ...NEW_BOOKING_REFUSALS, NO_SUCH_GROUP: 404, NOT_OPEN: 409 },
});

/** Puts the rooms nobody has taken on sale before the cut-off. */
export const releaseGroup = command({
  name: "reservations.releaseGroup",
  screens: ["group-bookings"],
  input: z.strictObject(which),
  result: Version,
  refusals: { ...GROUP_REFUSALS, NOTHING_HELD: 409 },
});

/** Ends the group and gives its rooms back. Its guests' bookings must be cancelled first, each by its own terms. */
export const cancelGroup = command({
  name: "reservations.cancelGroup",
  screens: ["group-bookings"],
  input: z.strictObject({ ...which, reason: z.string().trim().min(3, "Say why.").max(200) }),
  result: z.object({ version: z.int(), /** Stays on the group's bill until a refund is approved. */ owedBackKobo: z.int() }),
  refusals: { ...GROUP_REFUSALS, HAS_BOOKINGS: 409 },
});

/** The deposit, or any other money the organizer hands over. */
export const takeGroupPayment = command({
  name: "reservations.takeGroupPayment",
  screens: ["group-bookings"],
  input: z.strictObject({ groupId: Id, payment: PaymentIn }),
  result: z.object({ paidKobo: z.int() }),
  refusals: { NO_SUCH_GROUP: 404, NOT_OPEN: 409 },
});

export const GroupSummary = Details.extend({
  id: z.string(), number: z.string(), version: z.int(),
  status: z.enum(GROUP_STATUSES),
  arrival: z.string(), departure: z.string(), nights: z.int(), ratePlanId: z.string(), cutoff: z.string(),
  rooms: z.array(z.object({ roomTypeId: z.string(), rooms: z.int() })),
  /** Since when the rooms nobody took are on sale. Null while they are held. */
  releasedAt: z.int().nullable(),
  folioNumber: z.string(),
  /** All the rooms that were promised, with tax. */
  totalKobo: z.int(),
  paidKobo: z.int(),
  /** What the agreed deposit still asks for. */
  depositDueKobo: z.int(),
});
export type GroupSummary = z.infer<typeof GroupSummary>;

/** By arrival, from the groups that leave on or after `from`. */
export const groups = read({
  name: "reservations.groups",
  screens: ["group-bookings", "availability-board"],
  query: PAGE.extend({ from: Night.default("2000-01-01") }),
  result: pageOf(GroupSummary),
});

export const group = read({
  name: "reservations.group",
  screens: ["group-bookings"],
  query: z.object({ groupId: Id }),
  result: z.object({
    group: GroupSummary.extend({
      cancelReason: z.string(),
      nightList: z.array(z.object({
        night: z.string(), roomTypeId: z.string(), rateKobo: z.int(),
        /** Promised, with the ones taken. */
        held: z.int(),
        taken: z.int(),
        /** Neither taken nor released. */
        stillHeld: z.int(),
      })),
      /** The rooming list: the guests who are booked, and those whose booking ended. */
      bookings: z.array(BookingSummary),
      payments: z.array(z.object({
        id: z.string(), amountKobo: z.int(), method: z.enum(PAYMENT_METHODS), reference: z.string(), by: z.string(), at: z.int(),
      })),
    }).nullable(),
  }),
});

/** The price of a stay for one of the group's guests. */
export const groupQuote = read({
  name: "reservations.groupQuote",
  screens: ["group-bookings"],
  query: z.object({ groupId: Id, roomTypeId: Id, arrival: Night, nights: z.coerce.number().int().min(1).max(NIGHTS_AHEAD) }),
  result: z.object({
    /** Null when there is no such group. */
    quote: z.object({
      nights: z.array(z.object({ night: z.string(), rateKobo: z.int(), vatKobo: z.int() })),
      totalKobo: z.int(),
      /** Why it can't be sold like this, or null. */
      problem: z.string().nullable(),
    }).nullable(),
  }),
});

/** Who the held rooms in property.availability are held for. */
export const holds = read({
  name: "reservations.holds",
  screens: ["availability-board", "rate-calendar", "group-bookings", "waitlist"],
  query: z.object({ from: Night, nights: z.coerce.number().int().min(1).max(NIGHTS_AHEAD).default(14) }),
  result: z.object({
    items: z.array(z.object({
      night: z.string(), roomTypeId: z.string(), rooms: z.int(),
      /** Null: offered to a guest on the waiting list. */
      group: z.object({ id: z.string(), name: z.string() }).nullable(),
    })),
  }),
});
