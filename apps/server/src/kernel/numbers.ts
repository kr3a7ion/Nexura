import type { Db } from "./db.ts";

/** The next number people see, such as 2801. If the command is refused, the number is given back. */
export const nextNumber = (db: Db, name: "booking" | "guest" | "group" | "waitlist" | "account" | "receipt" | "invoice" | "approval" | "refund"): number =>
  db.prepare("UPDATE counters SET last = last + 1 WHERE name = ? RETURNING last").pluck().get(name) as number;
