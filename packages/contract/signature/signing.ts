// The guest signs the registration card: on a tablet paired with the desk, on the desk's own screen, or on paper.
import { z } from "zod";
import { command } from "../command.ts";
import { GuestContact, IdCard } from "../guests/guests.ts";
import { Id, NIGHTS_AHEAD } from "../property/fields.ts";
import { NOTHING, read } from "../read.ts";
import { secret } from "../secret.ts";

/** What "Guests sign on" can be for a desk. */
export const SIGN_DEVICES = ["tablet", "pad", "screen"] as const;
/** The box a signature is drawn in. */
export const SIGN_BOX = { width: 600, height: 190 };

/**
 * What the guest reads and agrees to, and no more. The server makes it, freezes its exact text and keeps that with the
 * signature. Screens read it from the text they get.
 */
export const SignCard = z.strictObject({
  /** Which wording and layout the screens use for it. */
  template: z.literal(1),
  /** Random, so that nobody can find out what a card says by trying guesses against its hash. Not shown. */
  blind: z.string(),
  hotel: z.string(),
  guest: z.string(), phone: z.string(), idType: z.string(), idLastFour: z.string(),
  adults: z.int(), children: z.int(),
  room: z.string(), type: z.string(), floor: z.int(),
  from: z.string(), to: z.string(), nights: z.int(),
  /** Before tax. Null when the nights differ: then only the total counts. */
  nightlyKobo: z.int().nullable(),
  /** The whole stay, with tax, and anything else that was on the bill. */
  totalKobo: z.int(),
  /** The time of the last day, such as "11:00". */
  leavesBy: z.string(),
  terms: z.array(z.string()),
});
export type SignCard = z.infer<typeof SignCard>;

const clamp = (value: number, most: number) => Math.min(Math.max(value, 0), most);
/** Nothing but lines between whole points. A pointer that left the box is put on its edge. */
const keepInBox = (path: string) => path.replace(/(-?\d+) (-?\d+)/g, (_, x, y) => `${clamp(Number(x), SIGN_BOX.width)} ${clamp(Number(y), SIGN_BOX.height)}`);
/** A stray touch, or a finger that did not move, is not a signature. */
const isSignature = (path: string) => new Set(path.match(/\d+ \d+/g)).size >= 4;

/** An SVG path. */
const Drawing = z.string().max(60_000, "That drawing is too long.")
  .regex(/^(M-?\d{1,4} -?\d{1,4}(L-?\d{1,4} -?\d{1,4})*)+$/, "That is not a signature.")
  .transform(keepInBox).refine(isSignature, "Ask the guest to sign in the box.");

/** What the guest drew, after "I agree and sign". */
const Signed = z.strictObject({
  requestId: Id,
  /** The hash of the card that was on the screen. */
  cardHash: z.string().regex(/^[0-9a-f]{64}$/),
  drawing: Drawing,
});
export type Signed = z.output<typeof Signed>;

const SETUP = ["device-management"];
const DESK = ["check-in", "walk-in"];
const OF_DESK = { NOT_YOURS: 403, /** It was removed, or never registered. */ NO_SUCH_DEVICE: 404 } as const;

export const setDeskSigning = command({
  name: "signature.setDeskSigning",
  screens: SETUP,
  input: z.strictObject({ deskId: Id, signsOn: z.enum(SIGN_DEVICES) }),
  result: z.object({}),
  refusals: { ...OF_DESK, NO_TABLET: 409, /** The pad's link comes later. */ PAD_NOT_READY: 409 },
});

/** A code to type on a tablet. It works once, for five minutes, and ends the desk's last one. */
export const makePairCode = command({
  name: "signature.makePairCode",
  screens: SETUP,
  input: z.strictObject({ deskId: Id }),
  result: z.object({ code: secret(z.string()), until: z.int() }),
  refusals: OF_DESK,
});

/**
 * Sent by the tablet. Its token is in a cookie that no script can read, and can only show and return cards of that desk.
 * The tablet that was paired before stops at once.
 */
export const pairTablet = command({
  name: "signature.pairTablet",
  screens: "public",
  input: z.strictObject({ code: secret(z.string().trim().toUpperCase().min(1, "Type the code.").max(20)) }),
  result: z.object({ desk: z.string(), hotel: z.string() }),
  refusals: { /** Never made, used, or replaced by a newer one. */ WRONG_CODE: 422, CODE_ENDED: 409, TOO_MANY_TRIES: 429 },
});

/** For a tablet that is lost, or goes to another desk. The desk then signs on its own screen. */
export const unpairTablet = command({
  name: "signature.unpairTablet",
  screens: SETUP,
  input: z.strictObject({ deskId: Id }),
  result: z.object({}),
  refusals: { ...OF_DESK, NO_TABLET: 409 },
});

/**
 * Freezes the card as the check-in or walk-in form is now, and asks the guest to sign it. It takes the place of the card
 * this desk asked for before. Nothing is booked: for a walk-in, the details typed so far are only on the card.
 */
export const askToSign = command({
  name: "signature.askToSign",
  needsToday: true,
  screens: DESK,
  input: z.strictObject({
    on: z.enum(["tablet", "screen"]),
    stay: z.union([
      z.strictObject({ bookingId: Id }),
      z.strictObject({ ratePlanId: Id, nights: z.int().min(1).max(NIGHTS_AHEAD), /** Names from the hotel's list. */ extras: z.array(z.string()).max(50).default([]) }),
    ]),
    guest: GuestContact,
    idCard: IdCard,
    adults: z.int().min(1).max(50),
    children: z.int().min(0).max(50).default(0),
    roomId: Id,
    /** What the guest was told the whole stay costs, with tax. */
    totalKobo: z.int().min(0),
  }),
  /** `card` is the exact text of a SignCard, for the desk's own screen. */
  result: z.object({ requestId: z.string(), cardHash: z.string(), card: secret(z.string()), until: z.int() }),
  refusals: { NO_SUCH_ROOM: 404, NO_TABLET: 409, NO_SUCH_BOOKING: 404, NOT_ARRIVING: 409, NOT_FOR_SALE: 409, NO_SUCH_EXTRA: 404, PRICE_CHANGED: 409 },
});

/** Takes the card off the device. */
export const cancelSigning = command({
  name: "signature.cancelSigning",
  screens: DESK,
  input: z.strictObject({ requestId: Id }),
  result: z.object({}),
  refusals: { NO_SUCH_REQUEST: 404 },
});

const ANSWERED = { /** Signed on another device, cancelled, or more than ten minutes old. */ REQUEST_ENDED: 409, /** The screen showed another card. */ WRONG_CARD: 409 } as const;

/** From the tablet: the guest has the card. */
export const reportShown = command({
  name: "signature.reportShown",
  screens: "tablet",
  input: z.strictObject({ requestId: Id }),
  result: z.object({}),
  refusals: { REQUEST_ENDED: 409 },
});

/** From the tablet, again and again until it is answered. The second time changes nothing, and has the same answer. */
export const submitSignature = command({
  name: "signature.submitSignature",
  screens: "tablet",
  input: Signed,
  result: z.object({ signatureId: z.string() }),
  refusals: ANSWERED,
});

/** The same from the desk's own screen. */
export const signOnScreen = command({
  name: "signature.signOnScreen",
  screens: DESK,
  input: Signed,
  result: z.object({ signatureId: z.string() }),
  refusals: ANSWERED,
});

/** The card as the guest signed it, to read or print again. It holds the guest's details and mark, so the audit log says who looked. */
export const showCard = command({
  name: "signature.showCard",
  screens: ["check-in", "walk-in", "in-house-guests", "guest-profiles"],
  input: z.strictObject({ bookingId: Id }),
  result: z.object({
    /** On paper the guest signs the printed card, so there is no drawing. */
    method: z.enum([...SIGN_DEVICES, "paper"]),
    drawing: z.string().nullable(),
    askedAt: z.int(),
    /** Null for paper, and when the tablet did not say. */
    shownAt: z.int().nullable(),
    signedAt: z.int(), takenBy: z.string(),
    /** Null for a computer that is not registered. */
    desk: z.string().nullable(), tablet: z.string().nullable(),
    /** The exact text of a SignCard, and its SHA-256. */
    card: secret(z.string()), cardHash: z.string(),
    /** The stay as it is now, with the price of everything charged to it. Null when it is as signed. Printed below the card, as changed after signing. */
    changed: z.object({ room: z.string(), to: z.string(), leavesBy: z.string(), totalKobo: z.int() }).nullable(),
    /** On the guest's own bill. Those after signing are printed below the card, and marked so. */
    payments: z.array(z.object({ amountKobo: z.int(), method: z.string(), at: z.int(), isAfterSigning: z.boolean() })),
  }),
  refusals: { NO_SUCH_BOOKING: 404, NO_SIGNATURE: 404 },
});

/** For check-in and walk-in: a signature given just before, or the word that the guest signs the printed card. */
export const SignedBy = z.union([z.strictObject({ signatureId: Id }), z.literal("paper")], "Ask the guest to sign, or choose Paper.");
export type SignedBy = z.output<typeof SignedBy>;
export const SIGNED_REFUSALS = {
  /** It was used already, or is more than a day old. */ NO_SUCH_SIGNATURE: 404,
  /** The room, the price, the dates or anything else on the card changed after the guest signed. They sign again. */ SIGNATURE_STALE: 409,
} as const;

const SignDevice = z.enum(SIGN_DEVICES);
const Tablet = z.object({
  name: z.string(),
  pairedAt: z.int(),
  /** Nothing was heard from it for 35 seconds. */ isSilent: z.boolean(),
  /** In percent. Not every browser tells it. */ battery: z.int().nullable(),
});

/** Every registered computer, and where its guests sign. */
export const desks = read({
  name: "signature.desks",
  screens: SETUP,
  query: NOTHING,
  result: z.object({ items: z.array(z.object({ deskId: z.string(), name: z.string(), signsOn: SignDevice, tablet: Tablet.nullable() })) }),
});

/** This computer, and the last card it asked a guest to sign. */
export const desk = read({
  name: "signature.desk",
  screens: DESK,
  query: NOTHING,
  result: z.object({
    /** Null on a computer that is not registered. It signs on its own screen. */
    desk: z.object({ deskId: z.string(), name: z.string() }).nullable(),
    signsOn: SignDevice,
    tablet: Tablet.nullable(),
    request: z.object({
      id: z.string(), on: SignDevice,
      state: z.enum(["sent", "reading", "signed", "cancelled", "ended"]),
      cardHash: z.string(), askedAt: z.int(), until: z.int(),
      signature: z.object({ id: z.string(), drawing: z.string(), signedAt: z.int() }).nullable(),
    }).nullable(),
  }),
});

/**
 * What the tablet shows now: the card to sign, or its welcome when there is none. It asks after each live event and each
 * heartbeat, which also tells the desk that it is on.
 */
export const tablet = read({
  name: "signature.tablet",
  screens: "tablet",
  query: z.object({ battery: z.coerce.number().int().min(0).max(100).optional() }),
  result: z.object({
    desk: z.string(), hotel: z.string(),
    /** `card` is the exact text of a SignCard. */
    request: z.object({ id: z.string(), card: z.string(), cardHash: z.string(), until: z.int() }).nullable(),
  }),
});
