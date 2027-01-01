// Guests waiting for a room of a type that is full on their nights.
import { z } from "zod";
import { command } from "../command.ts";
import { Email, Phone } from "../contact.ts";
import { Id, Night, NIGHTS_AHEAD } from "../property/fields.ts";
import { NOTHING, read } from "../read.ts";
import { Booked, NEW_BOOKING_REFUSALS, NewBooking } from "./bookings.ts";
import { SOURCES } from "./fields.ts";

const Entry = z.strictObject({
  name: z.string().trim().min(1, "Enter the guest's name.").max(120),
  phone: Phone,
  email: Email,
  isVip: z.boolean().default(false),
  roomTypeId: Id,
  arrival: Night,
  nights: z.int().min(1, "Check-out must be after check-in.").max(NIGHTS_AHEAD),
  source: z.enum(SOURCES),
  notes: z.string().trim().max(500).default(""),
});
/** They must be called when a room comes free. */
const canBeCalled = ({ phone, email }: { phone: string; email: string }) => phone !== "" || email !== "";
const CALL = { path: ["phone"], message: "Enter a phone number or an email." };

const which = { entryId: Id, version: z.int().positive() };
/** `CHANGED`: `details.current` is the entry now. */
const ENTRY_REFUSALS = { NO_SUCH_ENTRY: 404, CHANGED: 409 } as const;
const DATE_REFUSALS = { NO_SUCH_ROOM_TYPE: 404, IN_THE_PAST: 422, TOO_FAR_AHEAD: 422 } as const;
const Version = z.object({ version: z.int() });

/** At the end of the list. */
export const addToWaitlist = command({
  name: "reservations.addToWaitlist",
  screens: ["waitlist"],
  input: Entry.refine(canBeCalled, CALL),
  result: z.object({ entryId: z.string(), number: z.string() }),
  refusals: { ...DATE_REFUSALS, NOT_SET_UP: 409 },
});

export const changeWaitlistEntry = command({
  name: "reservations.changeWaitlistEntry",
  screens: ["waitlist"],
  input: Entry.extend(which).refine(canBeCalled, CALL),
  result: Version,
  refusals: { ...ENTRY_REFUSALS, ...DATE_REFUSALS, /** The room offered is for other nights or of another type. */ HAS_OFFER: 409 },
});

/** Puts an entry before another, or at the end. Rooms are offered in this order. */
export const moveOnWaitlist = command({
  name: "reservations.moveOnWaitlist",
  screens: ["waitlist"],
  input: z.strictObject({ entryId: Id, beforeId: Id.nullable() })
    .refine(({ entryId, beforeId }) => entryId !== beforeId, { path: ["beforeId"], message: "Choose another place." }),
  result: z.object({}),
  refusals: { NO_SUCH_ENTRY: 404 },
});

export const noteWaitlistCall = command({
  name: "reservations.noteWaitlistCall",
  screens: ["waitlist"],
  input: z.strictObject({ entryId: Id }),
  result: Version,
  refusals: { NO_SUCH_ENTRY: 404 },
});

/** They gave up. A room they were offered goes to the next guest. */
export const removeFromWaitlist = command({
  name: "reservations.removeFromWaitlist",
  screens: ["waitlist"],
  input: z.strictObject(which),
  result: z.object({}),
  refusals: ENTRY_REFUSALS,
});

/**
 * Keeps a room for the guest, who has been told, until they must answer. An offer that came to them from another
 * guest already keeps the room: this starts its time. The time can't be started twice.
 */
export const offerRoom = command({
  name: "reservations.offerRoom",
  needsToday: true,
  screens: ["waitlist"],
  input: z.strictObject({ ...which, hours: z.int().min(1).max(72).default(2) }),
  result: z.object({ version: z.int(), room: z.string(), answerBy: z.int() }),
  refusals: {
    ...ENTRY_REFUSALS,
    IN_THE_PAST: 422,
    /** A night is closed to new bookings, or asks for a longer stay. */
    NOT_FOR_SALE: 409,
    NO_ROOM_LEFT: 409,
    /** There is a room, but someone before them on the list wants it. */
    NOT_THEIR_TURN: 409,
    ALREADY_OFFERED: 409,
  },
});

/** Ends an offer. The room goes to the next guest who can use it, unless it is withdrawn: then it is on sale. */
export const endOffer = command({
  name: "reservations.endOffer",
  screens: ["waitlist"],
  input: z.strictObject({ ...which, why: z.enum(["declined", "no answer", "withdrawn"]) }),
  result: Version,
  refusals: { ...ENTRY_REFUSALS, NO_OFFER: 409 },
});

/** They said yes. The entry becomes a booking in the room they were offered, at today's price, and leaves the list. */
export const bookFromWaitlist = command({
  name: "reservations.bookFromWaitlist",
  screens: ["waitlist"],
  input: NewBooking.omit({ guestId: true, guest: true, isVip: true, roomTypeId: true, arrival: true, nights: true, rooms: true, source: true }).extend(which),
  result: Booked,
  refusals: { ...NEW_BOOKING_REFUSALS, ...ENTRY_REFUSALS, NO_OFFER: 409 },
});

export const WaitlistEntry = Entry.extend({
  id: z.string(), number: z.string(), version: z.int(),
  departure: z.string(),
  since: z.int(), calledAt: z.int().nullable(),
  /** Nobody can arrive on a day that has gone: ask for new dates. */
  hasPassed: z.boolean(),
  /** The room kept for them. `answerBy` is null until someone has told them. */
  offer: z.object({ roomId: z.string(), number: z.string(), madeAt: z.int(), answerBy: z.int().nullable() }).nullable(),
  /** How the last offer for these nights ended. They are then offered a room only after everybody else. */
  lastOffer: z.enum(["declined", "no answer", "ran out"]).nullable(),
  /** A room that can be offered to them now, with everybody before them served. */
  canOffer: z.object({ roomId: z.string(), number: z.string() }).nullable(),
});
export type WaitlistEntry = z.infer<typeof WaitlistEntry>;

/** In the order of the list. */
export const waitlist = read({
  name: "reservations.waitlist",
  screens: ["waitlist"],
  query: NOTHING,
  result: z.object({ items: z.array(WaitlistEntry) }),
});
