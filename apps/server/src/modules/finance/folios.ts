// A folio is a bill. It belongs to a booking or a group, and someone pays it: the guest, the group or a company.
import crypto from "node:crypto";
import type { PAYERS } from "@hms/contract/finance/bills";
import type { AppError } from "../../kernel/appError.ts";
import type { Db } from "../../kernel/db.ts";
import type { Context } from "../../runner/handler.ts";

export type Writing = Pick<Context, "db" | "now" | "changed"> & { person: { personId: string } };

export interface Folio {
  id: string;
  number: string;
  bookingId: string | null;
  groupId: string | null;
  /** The company that pays. */
  accountId: string | null;
  /** The company's purchase order. */
  reference: string;
}

const FOLIO = "SELECT id, number, booking_id AS bookingId, group_id AS groupId, account_id AS accountId, reference FROM folios";

export const findFolio = (db: Db, id: string) => db.prepare(`${FOLIO} WHERE id = ?`).get(id) as Folio | undefined;

export function getFolio({ db, refuse }: { db: Db; refuse(code: "NO_SUCH_BILL", message: string): AppError }, id: string): Folio {
  const folio = findFolio(db, id);
  if (!folio) throw refuse("NO_SUCH_BILL", "There is no such bill.");
  return folio;
}

/** The guest's own bill first, then those of companies. */
export const foliosOf = (db: Db, bookingId: string) =>
  db.prepare(`${FOLIO} WHERE booking_id = ? ORDER BY account_id IS NOT NULL, created_at, number`).all(bookingId) as [Folio, ...Folio[]];

export const groupFolioOf = (db: Db, groupId: string) => db.prepare(`${FOLIO} WHERE group_id = ?`).get(groupId) as Folio;

export const payerOf = ({ accountId, groupId }: Pick<Folio, "accountId" | "groupId">): (typeof PAYERS)[number] => (accountId ? "company" : groupId ? "group" : "guest");

/** The guest, the group or the company. */
export const payerNameOf = (db: Db, folioId: string) => db.prepare(`
  SELECT coalesce(a.name, r.name, g.name) FROM folios f LEFT JOIN accounts a ON a.id = f.account_id LEFT JOIN groups r ON r.id = f.group_id
    LEFT JOIN bookings b ON b.id = f.booking_id LEFT JOIN guests g ON g.id = b.guest_id WHERE f.id = ?`).pluck().get(folioId) as string;

/** Opens a bill with the booking or the group, so a deposit has a place to go, or for a company that will pay. */
export function openFolio({ db, now, changed }: Writing, folio: Partial<Folio> & Pick<Folio, "number">): Folio {
  const opened = { id: crypto.randomUUIDv7(), bookingId: null, groupId: null, accountId: null, reference: "", ...folio };
  db.prepare(`
    INSERT INTO folios (id, number, booking_id, group_id, account_id, reference, created_at)
    VALUES (@id, @number, @bookingId, @groupId, @accountId, @reference, @now)`).run({ ...opened, now });
  const { id, ...after } = opened;
  changed({ topic: "bills", record: "folio", id, version: 1, before: null, after, central: after });
  return opened;
}

/** Whether the stay or the group is still going on. After that only what is owed can be paid. */
export const isOpen = (db: Db, { bookingId, groupId }: Folio) => db.prepare(`
  SELECT EXISTS (SELECT 1 FROM bookings WHERE id = ? AND status IN ('confirmed', 'in house'))
      OR EXISTS (SELECT 1 FROM groups WHERE id = ? AND cancelled_at IS NULL)`).pluck().get(bookingId, groupId) === 1;

export function mustBeOpen({ db, refuse }: { db: Db; refuse(code: "NOT_OPEN", message: string): AppError }, folio: Folio): void {
  if (!isOpen(db, folio)) throw refuse("NOT_OPEN", `Bill ${folio.number} is closed.`);
}
