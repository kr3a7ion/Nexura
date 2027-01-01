// Receipts, invoices and credit notes. Each is saved as it was handed over and never made again from the bill, which goes on changing.
import crypto from "node:crypto";
import type { CreditNote, Document, DOCUMENT_KINDS, Invoice, Receipt } from "@hms/contract/finance/documents";
import { businessDate } from "../../kernel/businessDate.ts";
import type { Db } from "../../kernel/db.ts";
import { nextNumber } from "../../kernel/numbers.ts";
import { readHotel } from "../settings/public.ts";
import type { Folio, Writing } from "./folios.ts";

type Head = "number" | "at" | "businessDate" | "by" | "hotel" | "to" | "folioNumber" | "reference" | "stay";
type Body = Omit<Receipt, Head> | Omit<Invoice, Head> | Omit<CreditNote, Head>;
/** A bill, or a company's account, which has no bill of its own. */
export type About = Omit<Folio, "id"> & { id: string | null };

/** The company, the group, the company on the guest's profile, or the guest. */
const addresseeOf = (db: Db, { id, accountId }: About) => db.prepare(`
  SELECT CASE WHEN a.id IS NOT NULL THEN a.name WHEN r.id IS NOT NULL THEN r.name WHEN g.company <> '' THEN g.company ELSE g.name END AS name,
         CASE WHEN a.id IS NOT NULL THEN a.address WHEN r.id IS NOT NULL THEN '' WHEN g.company <> '' THEN g.company_address ELSE g.address END AS address,
         CASE WHEN a.id IS NOT NULL THEN a.tin WHEN g.company <> '' THEN g.company_tin ELSE '' END AS tin
  FROM (SELECT @id AS id, @accountId AS account_id) o LEFT JOIN accounts a ON a.id = o.account_id LEFT JOIN folios f ON f.id = o.id LEFT JOIN groups r ON r.id = f.group_id
    LEFT JOIN bookings b ON b.id = f.booking_id LEFT JOIN guests g ON g.id = b.guest_id`).get({ id, accountId }) as Document["to"];

function stayOf(db: Db, bookingId: string): Document["stay"] {
  const stay = db.prepare(`
    SELECT b.number AS bookingNumber, g.name AS guestName, b.arrival, b.departure, t.name AS roomType
    FROM bookings b JOIN guests g ON g.id = b.guest_id JOIN room_types t ON t.id = b.room_type_id WHERE b.id = ?`)
    .get(bookingId) as Omit<NonNullable<Document["stay"]>, "rooms">;
  const rooms = db.prepare(`
    SELECT r.number FROM room_nights n JOIN rooms r ON r.id = n.room_id WHERE n.booking_id = ? AND n.charge <> 'dropped'
    GROUP BY r.id ORDER BY min(n.night)`).pluck().all(bookingId) as string[];
  return { ...stay, rooms };
}

const PREFIX = { receipt: "RCT", invoice: "INV", "credit note": "CN" } satisfies Record<(typeof DOCUMENT_KINDS)[number], string>;

/** Gives a document the next number, in the command's own transaction, so a refused command leaves no gap. */
export function issue({ db, now, person, changed }: Writing, about: About, totalKobo: number, body: Body, creditsId: string | null = null): { id: string; number: string } {
  const { kind } = body;
  const id = crypto.randomUUIDv7();
  const { n, text } = nextNumber(db, kind);
  const number = `${PREFIX[kind]}-${text}`;
  const { name, details } = readHotel(db);
  const { checkInTime: _, checkOutTime: __, quietHours: ___, ...printed } = details;
  const day = businessDate(db)!;
  const content = {
    ...body,
    number, at: now, businessDate: day,
    by: db.prepare("SELECT name FROM staff WHERE id = ?").pluck().get(person.personId),
    hotel: { name, ...printed },
    to: addresseeOf(db, about),
    folioNumber: about.number,
    reference: about.reference,
    stay: about.bookingId === null ? null : stayOf(db, about.bookingId),
  };
  const after = { kind, number, folioId: about.id, accountId: about.id === null ? about.accountId : null, creditsId, totalKobo, businessDate: day };
  db.prepare(`
    INSERT INTO documents (id, kind, n, number, folio_id, account_id, credits_id, total_kobo, content, business_date, created_at, created_by)
    VALUES (@id, @kind, @n, @number, @folioId, @accountId, @creditsId, @totalKobo, @content, @businessDate, @now, @by)`)
    .run({ ...after, id, n, content: JSON.stringify(content), now, by: person.personId });
  changed({ topic: "bills", record: "document", id, version: 1, before: null, after, central: after });
  return { id, number };
}

export function findDocument(db: Db, id: string): Document | null {
  const content = db.prepare("SELECT content FROM documents WHERE id = ?").pluck().get(id) as string | undefined;
  return content === undefined ? null : JSON.parse(content);
}
