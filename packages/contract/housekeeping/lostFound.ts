// What guests left behind: where it is kept, and who it was given to. Nothing here is changed or deleted, only added to.
// A valuable leaves its place only after a second person confirms on their own account that they see it.
import { z } from "zod";
import { command } from "../command.ts";
import { ID_TYPES } from "../guests/guests.ts";
import { PersonId } from "../people/fields.ts";
import { Id } from "../property/fields.ts";
import { NOTHING, PAGE, pageOf, read } from "../read.ts";

export const FOUND_CATEGORIES = ["personal", "electronics", "money", "valuables", "jewellery", "clothing", "luggage", "documents"] as const;
/** Always valuable when they are logged. Anyone can mark another item as valuable. */
export const ALWAYS_VALUABLE: readonly string[] = ["electronics", "money", "valuables", "jewellery", "documents"];
export const FOUND_ITEM_STATES = ["kept", "returned", "sent", "thrown away"] as const;
/** So long a thing is kept before anyone may throw it away. */
export const KEEP_DAYS = 30;
/** The witness stands next to it, so confirming later means nothing. */
export const WITNESS_MINUTES = 30;

const Storage = z.string().trim().min(2, "Say where it is kept.").max(80);
const Receiver = {
  name: z.string().trim().min(2, "Enter the full name.").max(80),
  phone: z.string().trim().regex(/^(?=(?:\D*\d){7})[+\d][\d\s()-]*$/, "Enter a phone number like 0803 123 4567.").max(30),
};
/** A second person, who sees it now. Needed for a valuable. Nothing is done until they confirm it. */
const Witness = { witnessId: PersonId.nullable().default(null) };
const TAKING_OUT = {
  NO_SUCH_ITEM: 404, /** Someone gave it out or threw it away. */ ALREADY_GONE: 409, /** A cleaner does not hand out what was found. */ NOT_YOURS: 403,
  /** A valuable, or whoever says that it is not one would give it out alone. */ WITNESS_NEEDED: 422,
  /** They do not work here, clean rooms, or may be the same person as whoever asks. */ WRONG_WITNESS: 422,
} as const;
const TakenOut = z.object({ /** Nothing is done yet: the witness must confirm it on their own account. */ isWaiting: z.boolean() });
const WITNESSING = { /** Someone else was named, it was answered, or it was asked too long ago. */ NOT_WAITING: 409, WRONG_WITNESS: 422 } as const;
const HANDING_OUT_SCREENS = ["lost-found", "check-out", "guest-profiles"];

export const logFoundItem = command({
  name: "housekeeping.logFoundItem",
  screens: ["lost-found", "hk-tasks"],
  input: z.strictObject({
    description: z.string().trim().min(3, "Say what was found.").max(200),
    category: z.enum(FOUND_CATEGORIES),
    isValuable: z.boolean().default(false),
    /** Whoever had the room last is noted with it. */
    roomId: Id.nullable().default(null),
    /** Where else, such as the lobby. */
    area: z.string().trim().max(80).default(""),
    storage: Storage,
    /** Null: whoever logs it. */
    foundBy: PersonId.nullable().default(null),
    /** Null: now. */
    foundAt: z.int().nullable().default(null),
  }).refine(({ roomId, area }) => (roomId === null) !== (area === ""), { path: ["area"], message: "Say in which room or in which other place." }),
  result: z.object({ itemId: z.string(), number: z.string() }),
  refusals: { NO_SUCH_ROOM: 404, NO_SUCH_PERSON: 404, NOT_YET: 422 },
});

/** It is kept somewhere else now. */
export const moveFoundItem = command({
  name: "housekeeping.moveFoundItem",
  screens: ["lost-found"],
  input: z.strictObject({ itemId: Id, storage: Storage, ...Witness }),
  result: TakenOut,
  refusals: TAKING_OUT,
});

/** Whoever does this takes it out and gives it to this person. */
export const returnFoundItem = command({
  name: "housekeeping.returnFoundItem",
  screens: HANDING_OUT_SCREENS,
  input: z.strictObject({
    itemId: Id, ...Receiver,
    idType: z.enum(ID_TYPES),
    /** Only the end of the number, to prove which card was seen. Never send all of it. */
    idLastFour: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{4}$/, "Enter the last four letters or digits of the ID."),
    ...Witness,
  }),
  result: TakenOut,
  refusals: TAKING_OUT,
});

/** By courier. What it costs goes on the bill as any other charge. */
export const sendFoundItem = command({
  name: "housekeeping.sendFoundItem",
  screens: HANDING_OUT_SCREENS,
  input: z.strictObject({ itemId: Id, ...Receiver, address: z.string().trim().min(8, "Enter the whole address.").max(300), ...Witness }),
  result: TakenOut,
  refusals: TAKING_OUT,
});

export const throwAwayFoundItem = command({
  name: "housekeeping.throwAwayFoundItem",
  screens: ["lost-found"],
  input: z.strictObject({ itemId: Id, reason: z.string().trim().min(3, "Say what was done with it.").max(200), ...Witness }),
  result: TakenOut,
  refusals: { ...TAKING_OUT, /** `details.from`: when it may be. */ TOO_EARLY: 409, /** A valuable: only a hotel manager. */ MANAGER_NEEDED: 403 },
});

/** The witness says that they saw it. Only now it is done. */
export const confirmFoundItem = command({
  name: "housekeeping.confirmFoundItem",
  screens: "everyone",
  input: z.strictObject({ askId: Id }),
  result: z.object({}),
  refusals: WITNESSING,
});

export const declineFoundItem = command({
  name: "housekeeping.declineFoundItem",
  screens: "everyone",
  input: z.strictObject({ askId: Id }),
  result: z.object({}),
  refusals: WITNESSING,
});

/** Anyone may say that an item is valuable. Only a hotel manager may say that it is not. */
export const setFoundItemValue = command({
  name: "housekeeping.setFoundItemValue",
  screens: [...HANDING_OUT_SCREENS, "hk-tasks"],
  input: z.strictObject({ itemId: Id, isValuable: z.boolean(), reason: z.string().trim().min(3, "Say why.").max(200) }),
  result: z.object({}),
  refusals: { NO_SUCH_ITEM: 404, ALREADY_GONE: 409, MANAGER_NEEDED: 403 },
});

/** What this person was named for as the witness, and has not answered. */
export const toWitness = read({
  name: "housekeeping.toWitness",
  screens: "everyone",
  query: NOTHING,
  result: z.object({
    items: z.array(z.object({
      askId: z.string(), itemNumber: z.string(), description: z.string(), kind: z.enum(FOUND_ITEM_STATES), askedBy: z.string(), askedAt: z.int(),
      /** Who gets it. */
      name: z.string().nullable(), address: z.string().nullable(),
      /** Where it goes. */
      storage: z.string().nullable(), reason: z.string().nullable(),
    })),
  }),
});

/** A cleaner gets only what they logged themselves. */
export const foundItems = read({
  name: "housekeeping.foundItems",
  screens: ["lost-found"],
  query: z.object({ ...PAGE.shape, state: z.enum(FOUND_ITEM_STATES).optional() }),
  result: pageOf(z.object({
    id: z.string(), number: z.string(), description: z.string(), category: z.enum(FOUND_CATEGORIES), isValuable: z.boolean(),
    roomNumber: z.string().nullable(), area: z.string(),
    /** Who had the room last. Null for a cleaner. */
    guestName: z.string().nullable(), bookingId: z.string().nullable(),
    foundBy: z.string(), foundAt: z.int(), loggedBy: z.string(), loggedAt: z.int(),
    state: z.enum(FOUND_ITEM_STATES), storage: z.string(),
    /** What is to be done as soon as the witness confirms it. */
    waiting: z.object({ kind: z.enum(FOUND_ITEM_STATES), by: z.string(), witness: z.string(), at: z.int() }).nullable(),
    /** All that happened to it, the oldest first. */
    steps: z.array(z.object({
      kind: z.enum(FOUND_ITEM_STATES), at: z.int(), by: z.string(), witness: z.string().nullable(), storage: z.string().nullable(),
      /** Who got it, and why it was thrown away. Null for a cleaner. */
      to: z.object({ name: z.string(), phone: z.string(), idType: z.string().nullable(), idLastFour: z.string().nullable(), address: z.string().nullable() }).nullable(),
      reason: z.string().nullable(),
    })),
  })),
});

/** What the hotel still keeps from any stay of this guest, for check-out and the guest's profile. */
export const keptForGuest = read({
  name: "housekeeping.keptForGuest",
  screens: ["check-out", "guest-profiles", "in-house-guests"],
  query: z.object({ guestId: Id }),
  result: z.object({ items: z.array(z.object({ id: z.string(), number: z.string(), description: z.string(), isValuable: z.boolean(), storage: z.string(), foundAt: z.int() })) }),
});
