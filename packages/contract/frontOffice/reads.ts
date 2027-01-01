import { z } from "zod";
import { CLEANING_STATES } from "../housekeeping/cleaning.ts";
import { Id } from "../property/fields.ts";
import { NOTHING, read } from "../read.ts";
import { BOOKING_SCREENS } from "../reservations/fields.ts";
import { BookingSummary } from "../reservations/reads.ts";

/** Who comes, who is in the house and who left today. */
export const today = read({
  name: "frontOffice.today",
  screens: BOOKING_SCREENS,
  query: NOTHING,
  result: z.object({
    /** New nights start from it. */
    workingDay: z.string(),
    /** It changes at midnight. A guest whose departure is this day or earlier is due out. */
    checkOutDay: z.string(),
    /** Also those who should have come before today. */
    arrivals: z.array(BookingSummary),
    inHouse: z.array(BookingSummary),
    departed: z.array(BookingSummary),
  }),
});

/** In this order: a room with a guest in it is occupied, also when it is dirty. */
export const ROOM_STATES = ["occupied", "closed", "arriving", "inspected", "clean", "cleaning", "dirty"] as const;

export const rooms = read({
  name: "frontOffice.rooms",
  screens: [...BOOKING_SCREENS, "dashboard-mgmt", "availability-board", "hk-board", "hk-inspection", "work-orders"],
  query: NOTHING,
  result: z.object({
    items: z.array(z.object({
      roomId: z.string(), number: z.string(), roomTypeId: z.string(),
      state: z.enum(ROOM_STATES),
      cleaning: z.enum(CLEANING_STATES),
      /** Who is in it, or arrives today. */
      bookingId: z.string().nullable(),
    })),
  }),
});

/** Rooms with nobody in them that are free for the rest of a stay: to check in to, or to move to. The guest's own room first. */
export const roomsFor = read({
  name: "frontOffice.roomsFor",
  screens: ["check-in", "in-house-guests", "room-assignment"],
  query: z.object({ bookingId: Id }),
  result: z.object({
    items: z.array(z.object({
      roomId: z.string(), number: z.string(), roomTypeId: z.string(), cleaning: z.enum(CLEANING_STATES),
      /** Clean or inspected, so it can be given now. */
      isReady: z.boolean(),
      /** What the whole stay then costs, with tax. For a guest in the house it rises only when the room is of a dearer type. */
      totalKobo: z.int(),
    })),
  }),
});

/** Null when there is no such guest in the house. */
export const extendQuote = read({
  name: "frontOffice.extendQuote",
  screens: ["check-out", "in-house-guests"],
  query: z.object({ bookingId: Id, nights: z.coerce.number().int().min(1).max(30), /** The room for the added nights. Null: the same. */ roomId: Id.nullable().default(null) }),
  result: z.object({
    quote: z.object({ departure: z.string(), /** The added nights, each at its own price, before tax. */ added: z.array(z.object({ night: z.string(), rateKobo: z.int() })), addedKobo: z.int(), /** For the whole stay, with tax. */ totalKobo: z.int() }).nullable(),
  }),
});

/** What leaving now would change. Null when every night was used, or the guest is not in the house. */
export const earlyQuote = read({
  name: "frontOffice.earlyQuote",
  screens: ["check-out", "in-house-guests"],
  query: z.object({ bookingId: Id }),
  result: z.object({
    quote: z.object({
      unusedNights: z.int(), offKobo: z.int(), feeKobo: z.int(),
      /** The guest, or the group or company that would have paid for the first unused night. */
      feePaidBy: z.string(),
      /** For the whole stay, with tax. */
      totalKobo: z.int(),
    }).nullable(),
  }),
});
