// What is on a bill: the entries, and the nights and extras still to come. Both use the same tax calculation, so
// the total does not change when a night is posted (section 4.3).
import { addKobo, mulKobo, subKobo, type Kobo } from "@hms/contract/money";
import type { BillLine } from "@hms/contract/finance/bills";
import type { Extra as ExtraForSale } from "@hms/contract/settings/hotel";
import type { Db } from "../../kernel/db.ts";
import { nightsBetween } from "../../kernel/nights.ts";
import { vatOnMany } from "../../kernel/tax.ts";

/** One bill, all bills of a company, or everything for one stay, whoever pays it. */
type Of = { folioId: string } | { accountId: string } | { bookingId: string };
/** Many stays, as a JSON list. */
type Stays = { bookingIds: string };

type Charge = "planned" | "posted" | "dropped";

/** A night or an extra that a booking has, whether or not it is on the bill already. */
export interface Agreed {
  id: string;
  kind: "room" | "extra";
  charge: Charge;
  folioId: string;
  bookingId: string;
  description: string;
  night: string | null;
  quantity: number;
  amountKobo: Kobo;
  vatKobo: Kobo;
}

const idOf = (of: Of | Stays) => Object.values(of)[0] as string;

/** Which nights or extras, `x`. Those with no bill named are on the booking's own. */
const agreedOn = (of: Of | Stays) => {
  if ("bookingIds" in of) return "x.booking_id IN (SELECT value FROM json_each(@id))";
  if ("folioId" in of) {
    return "x.bill_folio_id = @id OR (x.bill_folio_id IS NULL AND x.booking_id = (SELECT booking_id FROM folios WHERE id = @id AND account_id IS NULL))";
  }
  return "accountId" in of ? "x.bill_folio_id IN (SELECT id FROM folios WHERE account_id = @id)" : "x.booking_id = @id";
};

const BILL = "coalesce(x.bill_folio_id, (SELECT id FROM folios WHERE booking_id = x.booking_id AND account_id IS NULL)) AS folioId";

export function nightsOn(db: Db, of: Of | Stays, charges: readonly Charge[] = ["planned"]): Agreed[] {
  const rows = db.prepare(`
    SELECT ${BILL}, x.booking_id AS bookingId, x.night, x.rate_kobo AS amountKobo, x.charge,
           t.name || CASE WHEN r.number IS NULL THEN ' room' ELSE ' Room ' || r.number END AS description
    FROM room_nights x JOIN room_types t ON t.id = x.room_type_id LEFT JOIN rooms r ON r.id = x.room_id
    WHERE (${agreedOn(of)}) AND x.charge IN (SELECT value FROM json_each(@charges)) ORDER BY x.booking_id, x.night`)
    .all({ id: idOf(of), charges: JSON.stringify(charges) }) as (Pick<Agreed, "folioId" | "bookingId" | "amountKobo" | "description" | "charge"> & { night: string })[];
  const vatOn = vatOnMany(db);
  return rows.map((row) => (
    { ...row, id: `night:${row.bookingId}:${row.night}`, kind: "room", quantity: 1, vatKobo: vatOn(row.amountKobo, row.night) }));
}

/** Each for the whole stay. Its tax is that of the day of arrival. */
export function extrasOn(db: Db, of: Of | Stays, charges: readonly Charge[] = ["planned"]): Agreed[] {
  const rows = db.prepare(`
    SELECT ${BILL}, x.booking_id AS bookingId, x.position, x.name AS description, x.price_kobo AS priceKobo, x.per, x.charge, b.arrival, b.departure
    FROM booking_extras x JOIN bookings b ON b.id = x.booking_id
    WHERE (${agreedOn(of)}) AND x.charge IN (SELECT value FROM json_each(@charges)) ORDER BY x.booking_id, x.position`)
    .all({ id: idOf(of), charges: JSON.stringify(charges) }) as
    (Pick<Agreed, "folioId" | "bookingId" | "description" | "charge"> & Pick<ExtraForSale, "priceKobo" | "per"> & { position: number; arrival: string; departure: string })[];
  const vatOn = vatOnMany(db);
  return rows.map(({ position, priceKobo, per, arrival, departure, ...row }) => {
    const quantity = per === "night" ? nightsBetween(arrival, departure).length : 1;
    const amountKobo = mulKobo(priceKobo, quantity);
    return { ...row, id: `extra:${row.bookingId}:${position}`, kind: "extra", night: null, quantity, amountKobo, vatKobo: vatOn(amountKobo, arrival) };
  });
}

export interface BillMoney {
  netKobo: Kobo;
  vatKobo: Kobo;
  totalKobo: Kobo;
  paidKobo: Kobo;
  /** Below zero: to give back. */
  dueKobo: Kobo;
}

function moneyOf(db: Db, of: Of, toCome: readonly Agreed[]): BillMoney {
  const id = idOf(of);
  const folios = "folioId" in of ? "folio_id = ?" : `folio_id IN (SELECT id FROM folios WHERE ${"accountId" in of ? "account_id" : "booking_id"} = ?)`;
  const [net, vat] = db.prepare(`
    SELECT coalesce(sum(amount_kobo) FILTER (WHERE kind <> 'vat'), 0), coalesce(sum(amount_kobo) FILTER (WHERE kind = 'vat'), 0)
    FROM folio_entries WHERE ${"bookingId" in of ? "booking_id = ?" : folios}`).raw().get(id) as [Kobo, Kobo];
  const paidKobo = db.prepare(`SELECT coalesce(sum(amount_kobo), 0) FROM payment_allocations WHERE ${folios}`).pluck().get(id) as Kobo;
  const netKobo = addKobo(net, ...toCome.map(({ amountKobo }) => amountKobo));
  const vatKobo = addKobo(vat, ...toCome.map((line) => line.vatKobo));
  const totalKobo = addKobo(netKobo, vatKobo);
  return { netKobo, vatKobo, totalKobo, paidKobo, dueKobo: subKobo(totalKobo, paidKobo) };
}

/** What was paid on a bill, `f.id`, and what was written off. */
export const SETTLED = `
  (SELECT coalesce(sum(amount_kobo), 0) FROM payment_allocations WHERE folio_id = f.id)
    - (SELECT coalesce(sum(amount_kobo), 0) FROM folio_entries WHERE folio_id = f.id AND kind = 'write-off')`;
export const settledOn = (db: Db, folioId: string) => db.prepare(`SELECT ${SETTLED} FROM folios f WHERE id = ?`).pluck().get(folioId) as Kobo;

/** With the nights and extras still to come. */
export const billMoney = (db: Db, of: Of): BillMoney => moneyOf(db, of, [...nightsOn(db, of), ...extrasOn(db, of)]);

/** Only what was charged already. */
export const postedMoney = (db: Db, of: Of): BillMoney => moneyOf(db, of, []);

/** What each stay comes to, whoever pays, and what is due on the guest's own bill. All at once, for the lists. */
export function moneyOfStays(db: Db, bookingIds: readonly string[]): Map<string, Pick<BillMoney, "totalKobo" | "paidKobo" | "dueKobo">> {
  const stays = { bookingIds: JSON.stringify(bookingIds) };
  const rows = db.prepare(`
    SELECT o.booking_id AS bookingId, o.id AS ownId,
           (SELECT coalesce(sum(amount_kobo), 0) FROM folio_entries WHERE booking_id = o.booking_id) AS totalKobo,
           (SELECT coalesce(sum(a.amount_kobo), 0) FROM folios f JOIN payment_allocations a ON a.folio_id = f.id WHERE f.booking_id = o.booking_id) AS paidKobo,
           (SELECT coalesce(sum(amount_kobo), 0) FROM folio_entries WHERE folio_id = o.id)
             - (SELECT coalesce(sum(amount_kobo), 0) FROM payment_allocations WHERE folio_id = o.id) AS dueKobo
    FROM folios o WHERE o.account_id IS NULL AND o.booking_id IN (SELECT value FROM json_each(?))`)
    .all(stays.bookingIds) as { bookingId: string; ownId: string; totalKobo: Kobo; paidKobo: Kobo; dueKobo: Kobo }[];
  const moneyOf = new Map(rows.map((row) => [row.bookingId, row]));
  for (const { bookingId, folioId, amountKobo, vatKobo } of [...nightsOn(db, stays), ...extrasOn(db, stays)]) {
    const money = moneyOf.get(bookingId)!;
    money.totalKobo = addKobo(money.totalKobo, amountKobo, vatKobo);
    if (folioId === money.ownId) money.dueKobo = addKobo(money.dueKobo, amountKobo, vatKobo);
  }
  return moneyOf;
}

/** Every line of a bill, what was charged first. `counts` is false for the two halves of a move or a void. */
export function linesOf(db: Db, folioId: string): BillLine[] {
  const guest = db.prepare("SELECT b.number AS bookingNumber, g.name AS guestName FROM bookings b JOIN guests g ON g.id = b.guest_id WHERE b.id = ?");
  const nobody = { bookingNumber: null, guestName: null };
  const withGuest = <T extends { bookingId: string | null }>(line: T) =>
    ({ ...line, ...(line.bookingId === null ? nobody : guest.get(line.bookingId) as { bookingNumber: string; guestName: string }) });
  const posted = db.prepare(`
    SELECT e.id, e.kind, e.category, e.description, e.booking_id AS bookingId, e.night, e.quantity, e.amount_kobo AS amountKobo,
           coalesce(v.amount_kobo, 0) AS vatKobo, 'posted' AS charge, e.answers_id IS NULL AND a.id IS NULL AS counts,
           (SELECT f.number FROM folio_entries m JOIN folios f ON f.id = m.folio_id WHERE m.moved_from_id = e.id) AS movedTo,
           (SELECT d.number FROM invoice_entries i JOIN documents d ON d.id = i.invoice_id WHERE i.entry_id = e.id AND i.credit_note_id IS NULL) AS invoiceNumber,
           (SELECT reason FROM reductions WHERE entry_id = e.id) AS reason, e.created_at AS at, s.name AS "by"
    FROM folio_entries e JOIN staff s ON s.id = e.created_by
      LEFT JOIN folio_entries v ON v.of_entry_id = e.id LEFT JOIN folio_entries a ON a.answers_id = e.id
    WHERE e.folio_id = ? AND e.kind <> 'vat' ORDER BY e.rowid`).all(folioId) as (Omit<BillLine, "counts" | "bookingNumber" | "guestName"> & { counts: 0 | 1 })[];
  const planned = [...nightsOn(db, { folioId }), ...extrasOn(db, { folioId })].map(({ folioId: _, ...line }) => (
    { ...line, category: "", charge: "planned" as const, counts: true, movedTo: null, invoiceNumber: null, reason: null, at: null, by: null }));
  return [...posted.map((line) => withGuest({ ...line, counts: line.counts === 1 })), ...planned.map(withGuest)];
}
