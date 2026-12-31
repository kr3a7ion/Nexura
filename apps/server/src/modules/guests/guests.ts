// Guest profiles: one per person, made the first time they book.
import crypto from "node:crypto";
import type { GuestContact, TIERS } from "@hms/contract/guests/guests";
import type { AppError } from "../../kernel/appError.ts";
import type { Db } from "../../kernel/db.ts";
import { nextNumber } from "../../kernel/numbers.ts";
import type { Context } from "../../runner/handler.ts";

export interface Guest extends GuestContact {
  number: string;
  version: number;
  tier: (typeof TIERS)[number];
  isVip: boolean;
  allergy: string;
}
export type Details = Omit<Guest, "number" | "version">;
type Changing = Pick<Context, "db" | "now" | "changed">;

const COLUMNS = {
  name: "name", phone: "phone", email: "email", nationality: "nationality", address: "address", company: "company",
  companyAddress: "company_address", companyTin: "company_tin", tier: "tier", isVip: "is_vip", allergy: "allergy",
} as const satisfies Record<keyof Details, string>;
const FIELDS = Object.keys(COLUMNS) as (keyof Details)[];

/** Two ways of writing one name or phone number give one key. */
export const nameKey = (name: string) => name.toLowerCase().replace(/\s+/g, " ").trim();
export const phoneKey = (phone: string) => phone.replace(/\D/g, "").slice(-10);

/** The digits to look for when someone types part of a number. Too few would find everybody. */
export function phonePart(text: string): string {
  const digits = phoneKey(text.replace(/^\s*(\+?234|0)/, ""));
  return digits.length >= 3 ? digits : "";
}

const columnsOf = (details: Details) => ({
  ...details, isVip: details.isVip ? 1 : 0, nameKey: nameKey(details.name), phoneKey: phoneKey(details.phone),
});

export function findGuest(db: Db, id: string): Guest | undefined {
  const row = db.prepare(`SELECT number, version, ${FIELDS.map((field) => `${COLUMNS[field]} AS ${field}`).join(", ")} FROM guests WHERE id = ?`)
    .get(id) as Omit<Guest, "isVip"> & { isVip: 0 | 1 } | undefined;
  return row && { ...row, isVip: row.isVip === 1 };
}

export function getGuest({ db, refuse }: { db: Db; refuse(code: "NO_SUCH_GUEST", message: string): AppError }, id: string): Guest {
  const guest = findGuest(db, id);
  if (!guest) throw refuse("NO_SUCH_GUEST", "That profile no longer exists.");
  return guest;
}

/**
 * The same name with the same phone, or with the same email when one of them has no phone. A name alone is not
 * proof, and many people can book with one agency's email.
 */
export function findSamePerson(db: Db, { name, phone, email }: GuestContact): string | undefined {
  return db.prepare(`
    SELECT id FROM guests WHERE name_key = @name AND (
      (@phone <> '' AND phone_key = @phone)
      OR (@email <> '' AND lower(email) = lower(@email) AND (@phone = '' OR phone_key = '')))
    ORDER BY phone_key = @phone DESC, id LIMIT 1`).pluck().get({ name: nameKey(name), phone: phoneKey(phone), email }) as string | undefined;
}

/** The audit log can never be cleaned, and a guest may ask to be forgotten. So it says which details changed, not what they are. */
function report({ changed }: Changing, id: string, version: number, before: object | null, after: object | null): void {
  changed({ topic: "guests", record: "guest", id, version, before, after });
}

export function makeGuest(context: Changing, details: Details): { guestId: string; number: string } {
  const { db, now } = context;
  const guestId = crypto.randomUUIDv7();
  const number = `G-${String(nextNumber(db, "guest")).padStart(3, "0")}`;
  db.prepare(`
    INSERT INTO guests (id, number, ${Object.values(COLUMNS).join(", ")}, name_key, phone_key, created_at, updated_at)
    VALUES (@guestId, @number, ${FIELDS.map((field) => `@${field}`).join(", ")}, @nameKey, @phoneKey, @now, @now)`)
    .run({ ...columnsOf(details), guestId, number, now });
  report(context, guestId, 1, null, { number });
  return { guestId, number };
}

/** Returns the version after the change. Nothing is written when nothing changes. */
export function changeGuest(context: Changing, id: string, details: Partial<Details>): number {
  const { db, now } = context;
  const { number, version, ...before } = findGuest(db, id)!;
  const after = { ...before, ...details };
  const fields = FIELDS.filter((field) => after[field] !== before[field]);
  if (fields.length === 0) return version;
  db.prepare(`
    UPDATE guests SET ${FIELDS.map((field) => `${COLUMNS[field]} = @${field}`).join(", ")}, name_key = @nameKey, phone_key = @phoneKey,
      version = version + 1, updated_at = @now WHERE id = @id`).run({ ...columnsOf(after), id, now });
  report(context, id, version + 1, { number }, { number, changed: fields });
  return version + 1;
}

export function addNote({ db, now, person, changed }: Changing & Pick<Context, "person">, guestId: string, text: string): void {
  const id = crypto.randomUUIDv7();
  db.prepare("INSERT INTO guest_notes (id, guest_id, text, created_at, created_by) VALUES (?, ?, ?, ?, ?)").run(id, guestId, text, now, person.personId);
  changed({ topic: "guests", record: "guestNote", id, version: 1, before: null, after: { guestId } });
}

/** Removes a profile that was joined into another. Its notes and bookings must have moved. */
export function removeGuest(context: Changing, id: string): void {
  const { number, version } = findGuest(context.db, id)!;
  context.db.prepare("DELETE FROM guests WHERE id = ?").run(id);
  report(context, id, version + 1, { number }, null);
}
