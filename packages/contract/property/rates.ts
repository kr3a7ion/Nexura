import { z } from "zod";
import { command } from "../command.ts";
import { NOTHING, read } from "../read.ts";
import { Id, Night, NIGHTS_AHEAD, Price, Squares } from "./fields.ts";

const PlanDetails = z.strictObject({
  name: z.string().trim().min(1, "Name the rate plan.").max(60, "Use 60 letters or fewer."),
  roomTypeIds: z.array(Id).min(1, "Choose at least one room type.").max(200),
  /** When it is meant for, in words. The server does not act on it. */
  dates: z.string().trim().max(60).default("Year-round"),
});

/**
 * What a plan charges. With no price of its own, each type is sold at the type's price. Otherwise the
 * price is given for one type, and the others keep the same ratio to it as their own prices.
 */
const PlanPrice = z.strictObject({ roomTypeId: Id, priceKobo: Price }).nullable();

export const addRatePlan = command({
  name: "property.addRatePlan",
  screens: ["rate-management"],
  input: PlanDetails.extend({ price: PlanPrice }),
  result: z.object({ ratePlanId: z.string() }),
  refusals: { NOT_YOURS: 403, NO_SUCH_ROOM_TYPE: 404, NAME_TAKEN: 409 },
});

export const changeRatePlan = command({
  name: "property.changeRatePlan",
  screens: ["rate-management"],
  input: PlanDetails.extend({ ratePlanId: Id, version: z.int().positive(), /** Can it be sold now? */ isOn: z.boolean() }),
  result: z.object({ version: z.int() }),
  refusals: { NOT_YOURS: 403, NO_SUCH_RATE_PLAN: 404, NO_SUCH_ROOM_TYPE: 404, CHANGED: 409, NAME_TAKEN: 409 },
});

export const setRatePlanPrice = command({
  name: "property.setRatePlanPrice",
  screens: ["rate-management"],
  input: z.strictObject({ ratePlanId: Id, price: PlanPrice, /** The first night at this price. */ from: Night }),
  result: z.object({ version: z.int() }),
  refusals: { NOT_YOURS: 403, NO_SUCH_RATE_PLAN: 404, NO_SUCH_ROOM_TYPE: 404, IN_THE_PAST: 422 },
});

export const removeRatePlan = command({
  name: "property.removeRatePlan",
  screens: ["rate-management"],
  input: z.strictObject({ ratePlanId: Id }),
  result: z.object({}),
  refusals: { NOT_YOURS: 403, NO_SUCH_RATE_PLAN: 404 },
});

/** Sets one price on every square picked in the rate calendar. Null goes back to the plan's price. */
export const setNightPrices = command({
  name: "property.setNightPrices",
  screens: ["rate-calendar"],
  input: z.strictObject({ ratePlanId: Id, squares: Squares, priceKobo: Price.nullable() }),
  result: z.object({ version: z.int() }),
  refusals: { NOT_YOURS: 403, NO_SUCH_RATE_PLAN: 404, NO_SUCH_ROOM_TYPE: 404, IN_THE_PAST: 422 },
});

/** Closes nights to new bookings, or asks for a shortest stay, in every plan. It changes no count and no booking. */
export const setNightRules = command({
  name: "property.setNightRules",
  screens: ["rate-calendar", "availability-board"],
  input: z.strictObject({
    squares: Squares,
    isClosed: z.boolean(),
    /** A stay that includes the night must be this long. 1 is no restriction. */
    minNights: z.int().min(1).max(30),
  }),
  result: z.object({}),
  refusals: { NOT_YOURS: 403, NO_SUCH_ROOM_TYPE: 404, IN_THE_PAST: 422 },
});

const RATE_SCREENS = [
  "rate-management", "rate-calendar", "new-reservation", "walk-in", "check-in", "group-bookings", "waitlist", "reservation-grid", "room-types",
];

export const ratePlans = read({
  name: "property.ratePlans",
  screens: RATE_SCREENS,
  query: NOTHING,
  result: z.object({
    items: z.array(z.object({
      id: z.string(), name: z.string(), dates: z.string(), isOn: z.boolean(), version: z.int(), roomTypeIds: z.array(z.string()),
      /** Every price since the one in force on the working day. */
      prices: z.array(z.object({ from: z.string(), roomTypeId: z.string().nullable(), priceKobo: z.int().nullable() })),
    })),
  }),
});

export const rateCalendar = read({
  name: "property.rateCalendar",
  screens: RATE_SCREENS,
  query: z.object({ ratePlanId: Id, from: Night, nights: z.coerce.number().int().min(1).max(62).default(14) }),
  result: z.object({
    items: z.array(z.object({
      night: z.string(), roomTypeId: z.string(),
      priceKobo: z.int(),
      /** Set for this night, and not by the plan. */
      isOwnPrice: z.boolean(), isClosed: z.boolean(), minNights: z.int(),
    })),
  }),
});

/** What a stay would cost. It does not say whether a room is free: property.availability does. */
export const quote = read({
  name: "property.quote",
  screens: RATE_SCREENS,
  query: z.object({ ratePlanId: Id, roomTypeId: Id, from: Night, nights: z.coerce.number().int().min(1).max(NIGHTS_AHEAD) }),
  result: z.object({
    nights: z.array(z.object({ night: z.string(), rateKobo: z.int(), vatKobo: z.int() })),
    netKobo: z.int(),
    vatKobo: z.int(),
    totalKobo: z.int(),
    /** Why it can't be sold like this, or null. */
    problem: z.string().nullable(),
  }),
});
