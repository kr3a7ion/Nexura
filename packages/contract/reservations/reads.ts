import { z } from "zod";
import { PAYERS } from "../finance/bills.ts";
import { PAYMENT_METHODS } from "../finance/payments.ts";
import { Id, Night } from "../property/fields.ts";
import { PAGE, pageOf, read } from "../read.ts";
import { BOOKING_SCREENS, BOOKING_STATUSES, SOURCES } from "./fields.ts";

const Part = z.object({ roomId: z.string(), number: z.string(), from: z.string(), /** The morning they leave it. */ until: z.string() });

export const BookingSummary = z.object({
  id: z.string(), number: z.string(), version: z.int(),
  status: z.enum(BOOKING_STATUSES),
  guestId: z.string(), guestName: z.string(), isVip: z.boolean(),
  /** The type booked. */
  roomTypeId: z.string(),
  groupId: z.string().nullable(),
  arrival: z.string(), departure: z.string(), nights: z.int(),
  /** Empty while it has no room. With more than one, the guest moves on each `from` after the first. */
  rooms: z.array(Part),
  /** The room the guest is in, or was last in. Null before check-in. */
  roomId: z.string().nullable(),
  checkedInAt: z.int().nullable(), checkedOutAt: z.int().nullable(),
  /** The time they leave by, such as "14:00". Null: the hotel's own. */
  leavesBy: z.string().nullable(),
  adults: z.int(), children: z.int(), source: z.enum(SOURCES), eta: z.string(), requests: z.string(),
  /** The whole stay with tax, whoever pays: what was charged, and what is still to come. */
  totalKobo: z.int(),
  /** On the guest's own bill, and on a company's bill for this stay. */
  paidKobo: z.int(),
  /** What the guest's own bill still asks for. Below zero: to give back. */
  dueKobo: z.int(),
});
export type BookingSummary = z.infer<typeof BookingSummary>;

/** Every booking with a night or a departure in these days, by arrival. */
export const bookings = read({
  name: "reservations.bookings",
  screens: BOOKING_SCREENS,
  query: PAGE.extend({ from: Night, nights: z.coerce.number().int().min(1).max(62).default(14), status: z.enum(BOOKING_STATUSES).optional() }),
  result: pageOf(BookingSummary),
});

/** At most 50, the latest first, by booking number, or the guest's name, phone or email. */
export const search = read({
  name: "reservations.search",
  screens: BOOKING_SCREENS,
  query: z.object({ text: z.string().trim().min(2, "Type at least two characters.").max(80) }),
  result: z.object({ items: z.array(BookingSummary) }),
});

export const booking = read({
  name: "reservations.booking",
  screens: BOOKING_SCREENS,
  query: z.object({ bookingId: Id }),
  result: z.object({
    booking: BookingSummary.extend({
      ratePlanId: z.string(),
      /** How the guest signed the registration card. "paper": look for the printed one. Null before check-in. */
      signedOn: z.enum(["tablet", "pad", "screen", "paper"]).nullable(),
      nightList: z.array(z.object({
        night: z.string(), roomId: z.string().nullable(), rateKobo: z.int(), vatKobo: z.int(),
        charge: z.enum(["planned", "posted"]),
      })),
      /** Prices for the whole stay. */
      extras: z.array(z.object({ name: z.string(), priceKobo: z.int(), vatKobo: z.int() })),
      /** The guest's own bill first, then those of a company or the group that pay for some of the stay. The totals are of the whole bill. */
      bills: z.array(z.object({
        folioId: z.string(), number: z.string(), payer: z.enum(PAYERS), payerName: z.string(), totalKobo: z.int(), paidKobo: z.int(), dueKobo: z.int(),
      })),
      payments: z.array(z.object({
        id: z.string(), amountKobo: z.int(), method: z.enum(PAYMENT_METHODS), reference: z.string(), by: z.string(), at: z.int(),
      })),
      /** What the hotel's terms still ask for before keys are given, for the nights that the guest pays. */
      depositDueKobo: z.int(),
      /** The latest first. */
      notes: z.array(z.object({ text: z.string(), by: z.string(), at: z.int() })),
      ending: z.object({ reason: z.string(), feeKobo: z.int(), keptKobo: z.int(), billedKobo: z.int(), owedBackKobo: z.int(), by: z.string(), at: z.int() }).nullable(),
    }).nullable(),
  }),
});

/** What all nights would come to at an agreed rate, with VAT. Null when there is no such booking. */
export const rateQuote = read({
  name: "reservations.rateQuote",
  screens: BOOKING_SCREENS,
  query: z.object({ bookingId: Id, rateKobo: z.coerce.number().int().positive().max(10_000_000_000) }),
  result: z.object({ quote: z.object({ nights: z.int(), totalKobo: z.int() }).nullable() }),
});

/** Arrivals in these days that have no room yet. */
export const toAssign = read({
  name: "reservations.toAssign",
  screens: ["room-assignment", "reservation-grid", "arrivals"],
  query: z.object({ from: Night, nights: z.coerce.number().int().min(1).max(62).default(1) }),
  result: z.object({
    items: z.array(z.object({
      booking: BookingSummary,
      /** Free on every night of the stay. */
      freeRooms: z.array(z.object({ roomId: z.string(), number: z.string() })),
      /** When no one room is free for the whole stay: the best way to share it. Null when some night has no room at all. */
      split: z.array(Part).nullable(),
    })),
  }),
});

/** What ending an open booking now would cost the guest. */
export const endQuote = read({
  name: "reservations.endQuote",
  screens: ["cancellation", "reservation-search", "arrivals"],
  query: z.object({ bookingId: Id, kind: z.enum(["cancelled", "no show"]) }),
  result: z.object({
    /** Null when the booking is no longer open. */
    quote: z.object({
      /** Whole hours until check-in. Below zero once it has passed. */
      hoursAhead: z.int(),
      /** By the hotel's terms, with tax. */
      feeKobo: z.int(),
      /** The part of the fee that the guest's payments cover. */
      keptKobo: z.int(),
      /** The whole fee, on the bill of the group or company that paid for the first night. Then the guest pays none. */
      billedKobo: z.int(),
      owedBackKobo: z.int(),
    }).nullable(),
  }),
});
