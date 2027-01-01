// The only code that puts something on a bill. An entry is never changed: a wrong one is answered by another.
import crypto from "node:crypto";
import type { BillLine } from "@hms/contract/finance/bills";
import { addKobo, mulKobo, subKobo, type Kobo } from "@hms/contract/money";
import { businessDate } from "../../kernel/businessDate.ts";
import type { Db } from "../../kernel/db.ts";
import { vatOn, vatWithin } from "../../kernel/tax.ts";
import { extrasOn, nightsOn, type Agreed } from "./bill.ts";
import type { Folio, Writing } from "./folios.ts";

type Entry = Pick<BillLine, "kind" | "category" | "description" | "bookingId" | "night" | "quantity" | "amountKobo" | "vatKobo">;

/** The earlier entry that a new one takes off, or was moved from. */
type Link = { answers: string } | { movedFrom: string };

const vatEntryOf = (db: Db, entryId: string) =>
  db.prepare("SELECT id FROM folio_entries WHERE of_entry_id = ?").pluck().get(entryId) as string | undefined;

/**
 * Puts a line and its VAT on a bill. The VAT is an entry of its own, so the day's tax can be added up. It counts on the open
 * day. Only a night after that counts on its own day, when a guest leaves while earlier days are still to be closed.
 */
export function addEntry({ db, now, person, changed }: Writing, folioId: string, entry: Entry, link?: Link): string {
  const open = businessDate(db)!;
  const day = entry.kind === "room" && entry.night! > open ? entry.night! : open;
  function add(kind: BillLine["kind"] | "vat", amountKobo: Kobo, ofEntryId: string | null, earlier: (id: string) => string | undefined): string {
    const id = crypto.randomUUIDv7();
    const { description, category, bookingId, night, quantity } = entry;
    const row = {
      folioId, bookingId, kind, category, night: kind === "room" ? night : null, quantity, ofEntryId,
      answersId: link && "answers" in link ? earlier(link.answers) ?? null : null,
      movedFromId: link && "movedFrom" in link ? earlier(link.movedFrom) ?? null : null,
      amountKobo, businessDate: day,
    };
    db.prepare(`
      INSERT INTO folio_entries (id, folio_id, booking_id, kind, category, description, night, quantity, of_entry_id, answers_id, moved_from_id,
                                 amount_kobo, business_date, created_at, created_by)
      VALUES (@id, @folioId, @bookingId, @kind, @category, @description, @night, @quantity, @ofEntryId, @answersId, @movedFromId,
              @amountKobo, @businessDate, @now, @by)`).run({ ...row, id, description, now, by: person.personId });
    // The description is what someone typed, so it stays out of the audit log and out of central.
    changed({ topic: "bills", record: "folioEntry", id, version: 1, before: null, after: row, central: row });
    return id;
  }
  const id = add(entry.kind, entry.amountKobo, null, (earlier) => earlier);
  if (entry.vatKobo !== 0) add("vat", entry.vatKobo, id, (earlier) => vatEntryOf(db, earlier));
  return id;
}

/** What something costs with VAT today. The price of one is before VAT. */
export function priceOf(db: Db, { quantity, unitKobo }: { quantity: number; unitKobo: Kobo }) {
  const amountKobo = mulKobo(unitKobo, quantity);
  const vatKobo = vatOn(db, amountKobo, businessDate(db)!);
  return { amountKobo, vatKobo, totalKobo: addKobo(amountKobo, vatKobo) };
}

export const addCharge = (context: Writing, folio: Folio, charge: Pick<Entry, "category" | "description" | "quantity" | "amountKobo" | "vatKobo">): string =>
  addEntry(context, folio.id, { ...charge, kind: "charge", bookingId: folio.bookingId, night: null });

/** Puts a fee that includes VAT on the bill, as the fee and its tax. */
export function addFee(context: Writing, folioId: string, bookingId: string, kind: "cancellation fee" | "no-show fee", withVatKobo: Kobo): void {
  const vatKobo = vatWithin(context.db, withVatKobo, businessDate(context.db)!);
  const description = kind === "no-show fee" ? "No-show fee" : "Cancellation fee";
  addEntry(context, folioId, { kind, category: "", description, bookingId, night: null, quantity: 1, amountKobo: subKobo(withVatKobo, vatKobo), vatKobo });
}

/** The price is before VAT, as the price of a night is. */
export function addEarlyFee(context: Writing, folioId: string, bookingId: string, price: Pick<Entry, "amountKobo" | "vatKobo">): void {
  addEntry(context, folioId, { ...price, kind: "charge", category: "Extras", description: "Fee for leaving early", bookingId, night: null, quantity: 1 });
}

const postAgreed = (context: Writing, agreed: readonly Agreed[]) => {
  for (const { folioId, ...line } of agreed) addEntry(context, folioId, { ...line, category: "" });
};

/** Charges these nights of a booking, each to the bill it was agreed for. For check-out and the close of the day. */
export function postNights(context: Writing, bookingId: string, nights: readonly string[]): void {
  const { db } = context;
  const isOnABill = db.prepare(`
    SELECT 1 FROM folio_entries e WHERE booking_id = ? AND night = ? AND answers_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM folio_entries WHERE answers_id = e.id)`);
  const agreed = nightsOn(db, { bookingId }, ["planned", "posted"]).filter(({ night }) => nights.includes(night!));
  if (agreed.length < nights.length || agreed.some(({ night }) => isOnABill.get(bookingId, night))) {
    throw new Error(`Booking ${bookingId} has a night that is not agreed, or is on the bill already.`);
  }
  for (const night of nights) db.prepare("UPDATE room_nights SET charge = 'posted' WHERE booking_id = ? AND night = ?").run(bookingId, night);
  postAgreed(context, agreed);
}

/** Charges what was ordered with the booking. For check-in. */
export function postExtras(context: Writing, bookingId: string): void {
  const agreed = extrasOn(context.db, { bookingId });
  context.db.prepare("UPDATE booking_extras SET charge = 'posted' WHERE booking_id = ? AND charge = 'planned'").run(bookingId);
  postAgreed(context, agreed);
}
