import { z } from "zod";
import { command } from "../command.ts";
import { NOTHING, read } from "../read.ts";

const optional = (pattern: RegExp, message: string) =>
  z.string().trim().max(80).refine((text) => text === "" || pattern.test(text), message).default("");
const ClockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Enter the time as HH:MM.");
const Percent = z.int().min(0).max(100, "Enter 0 to 100 percent.");

/** Printed on bills. Whatever is empty is left off the paper. */
export const HotelDetails = z.strictObject({
  address: z.string().trim().max(200).default(""),
  legalName: z.string().trim().max(120).default(""),
  tin: optional(/^\d[\d\s-]{7,16}$/, "Enter the tax number as digits, like 12345678-0001, or leave it empty."),
  phone: optional(/^(?=(?:\D*\d){7})[+\d][\d\s()-]*$/, "Enter a phone number like 0803 123 4567, or leave it empty."),
  email: optional(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Enter an email like info@hotel.com, or leave it empty."),
  bankName: z.string().trim().max(80).default(""),
  bankAccountName: z.string().trim().max(120).default(""),
  bankAccountNo: optional(/^\d{10}$/, "Enter the 10-digit bank account number, or leave it empty."),
  checkInTime: ClockTime.default("14:00"),
  checkOutTime: ClockTime.default("11:00"),
});
export type HotelDetails = z.output<typeof HotelDetails>;

/** The hotel's terms. A percentage is a share of one night's rate. */
export const BookingPolicy = z.strictObject({
  /** Nights paid before keys are given. */
  depositNights: z.int().min(0, "Enter a deposit of 0 to 7 nights.").max(7, "Enter a deposit of 0 to 7 nights.").default(1),
  /** Walk-ins pay the whole stay first. */
  walkInFull: z.boolean().default(true),
  /** Hours before check-in until which cancelling is free. */
  freeHours: z.int().min(0).max(720).default(48),
  cancelPct: Percent.default(50),
  noShowPct: Percent.default(100),
  earlyPct: Percent.default(50),
});
export type BookingPolicy = z.output<typeof BookingPolicy>;

/** Sold with a booking, before VAT. A price of 0 is free. "trip" is a pickup from an airport. */
const Extra = z.strictObject({
  name: z.string().trim().min(1, "Name the extra.").max(80),
  priceKobo: z.int().min(0).max(10_000_000_000),
  per: z.enum(["stay", "night", "trip"]),
});
export type Extra = z.output<typeof Extra>;

/** The version the form was opened with. */
const version = z.int().positive();
const saved = z.object({ version: z.int() });

export const setHotelDetails = command({
  name: "settings.setHotelDetails",
  screens: ["hotel-config"],
  input: z.strictObject({ version, details: HotelDetails }),
  result: saved,
  refusals: { NOT_YOURS: 403, CHANGED: 409 },
});

export const setBookingPolicy = command({
  name: "settings.setBookingPolicy",
  screens: ["fo-setup"],
  input: z.strictObject({ version, policy: BookingPolicy }),
  result: saved,
  refusals: { NOT_YOURS: 403, CHANGED: 409 },
});

/** Replaces the whole list. */
export const setExtras = command({
  name: "settings.setExtras",
  screens: ["fo-setup"],
  input: z.strictObject({ version, extras: z.array(Extra).max(200) }),
  result: saved,
  refusals: { NOT_YOURS: 403, CHANGED: 409, LISTED_TWICE: 422 },
});

export const hotel = read({
  name: "settings.hotel",
  screens: "everyone",
  query: NOTHING,
  result: z.object({
    name: z.string(),
    version: z.int(),
    details: HotelDetails,
    bookingPolicy: BookingPolicy,
    extras: z.array(Extra),
    /** The day the books are on. Null until setup gives it. */
    businessDate: z.string().nullable(),
    /** The day that arrivals and new nights start from (section 4.4). */
    workingDay: z.string(),
  }),
});
