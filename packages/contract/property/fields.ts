import { z } from "zod";

export const Id = z.string().min(1).max(64);

/** A night, or a day, as text such as "2026-06-24". The night of the 24th ends on the morning of the 25th. */
export const Night = z.iso.date("Enter a date as YYYY-MM-DD.")
  .refine((night) => night >= "2000-01-01" && night <= "2099-12-31", "Choose a date from 2000 to 2099.");

/** How far ahead the hotel takes bookings, closes rooms and shows its counts. */
export const NIGHTS_AHEAD = 365;

/** ₦1. No room is free, not even by rounding. */
export const LOWEST_PRICE = 100;

/** Whole kobo. ₦100 million a night is more than any room, so a larger number is a mistake. */
export const Price = z.int().min(LOWEST_PRICE, "Enter a price of at least ₦1.").max(10_000_000_000, "That price is too high.");

/** Any capital or small letters are the same room. */
export const RoomNumber = z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{1,6}$/, "Enter a room number: up to 6 letters or digits.");

/** One room type on one night, as a square of the rate calendar. */
export const Squares = z.array(z.strictObject({ roomTypeId: Id, night: Night })).min(1, "Pick a night first.").max(2000);
