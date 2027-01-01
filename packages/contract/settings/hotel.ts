import { z } from "zod";
import { command } from "../command.ts";
import { BankAccountNumber, Email, Phone, TaxNumber } from "../contact.ts";
import { Price } from "../property/fields.ts";
import { NOTHING, read } from "../read.ts";

export const ClockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Enter the time as HH:MM.");
const Percent = z.int().min(0).max(100, "Enter 0 to 100 percent.");

/** Printed on bills. Whatever is empty is left off the paper. */
export const HotelDetails = z.strictObject({
  address: z.string().trim().max(200).default(""),
  legalName: z.string().trim().max(120).default(""),
  tin: TaxNumber,
  phone: Phone,
  email: Email,
  bankName: z.string().trim().max(80).default(""),
  bankAccountName: z.string().trim().max(120).default(""),
  bankAccountNo: BankAccountNumber,
  checkInTime: ClockTime.default("14:00"),
  checkOutTime: ClockTime.default("11:00"),
  /** Such as "10 PM to 7 AM". On the registration card, when it is filled in. */
  quietHours: z.string().trim().max(60).default(""),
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

/** What the hotel washes, before VAT. Each piece has one price. */
export const Laundry = z.strictObject({
  prices: z.array(z.strictObject({ item: z.string().trim().min(1, "Name the piece.").max(80), priceKobo: Price })).max(100).default([]),
});
export type Laundry = z.output<typeof Laundry>;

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

/** Replaces the whole list. What was asked for already keeps its price. */
export const setLaundryPrices = command({
  name: "settings.setLaundryPrices",
  screens: ["hk-setup"],
  input: z.strictObject({ version, laundry: Laundry }),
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
    laundry: Laundry,
    /** The day the books are on. Null until setup gives it. */
    businessDate: z.string().nullable(),
    /** The day that arrivals and new nights start from (section 4.4). */
    workingDay: z.string(),
  }),
});
