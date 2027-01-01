// The ID a guest shows at check-in. The number is encrypted, and leaves the database only when someone asks to see it.
import type { IdCard } from "@hms/contract/guests/guests";
import type { Secret } from "@hms/contract/secret";
import type { Db } from "../../kernel/db.ts";
import { seal, unseal } from "../../kernel/hotelKey.ts";
import type { Context } from "../../runner/handler.ts";

const LONG_ENOUGH = 8;

/** What may be shown of a number. Nothing of a short one, because four digits would be most of it. */
export function lastFourOf(number: Secret): string {
  const text = number.reveal();
  return text.length >= LONG_ENOUGH ? text.slice(-4) : "";
}

export function recordIdCard({ db, now, person }: Pick<Context, "db" | "now" | "person">, bookingId: string, { type, number, expiresOn }: IdCard): void {
  db.prepare("INSERT INTO guest_ids (booking_id, type, sealed_number, last_four, expires_on, seen_at, seen_by) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(bookingId, type, seal(db, number), lastFourOf(number), expiresOn, now, person.personId);
}

const LATEST = "FROM guest_ids i JOIN bookings b ON b.id = i.booking_id WHERE b.guest_id = ? ORDER BY i.seen_at DESC LIMIT 1";

export const idCardOf = (db: Db, guestId: string) =>
  (db.prepare(`SELECT i.type, i.last_four AS lastFour, i.expires_on AS expiresOn, i.seen_at AS seenAt ${LATEST}`).get(guestId) ?? null) as
    { type: string; lastFour: string; expiresOn: string | null; seenAt: number } | null;

export function idNumberOf(db: Db, guestId: string): Secret | null {
  const sealed = db.prepare(`SELECT i.sealed_number ${LATEST}`).pluck().get(guestId) as Buffer | undefined;
  return sealed ? unseal(db, sealed) : null;
}
