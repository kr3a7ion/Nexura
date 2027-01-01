// Tax that companies withheld: how much of a bill it may settle, and the certificates for it.
import crypto from "node:crypto";
import { WITHHELD_LIMIT_BP, type Certificate } from "@hms/contract/finance/accounts";
import { formatNaira, mulRate, type Kobo } from "@hms/contract/money";
import type { AppError, Extra } from "../../kernel/appError.ts";
import type { Db } from "../../kernel/db.ts";
import type { Folio, Writing } from "./folios.ts";
import type { Lot } from "./payments.ts";

/** Whether the tax on a bill, with this, is above what may be entered without a second person. Only what was charged already counts. */
export function isHighTax(db: Db, folioId: string, addedKobo: Kobo): boolean {
  const [chargedKobo, withheldKobo] = db.prepare(`
    SELECT (SELECT coalesce(sum(amount_kobo), 0) FROM folio_entries WHERE folio_id = @folioId AND kind NOT IN ('vat', 'write-off')),
           (SELECT coalesce(sum(a.amount_kobo), 0) FROM payment_allocations a JOIN payments p ON p.id = a.payment_id WHERE a.folio_id = @folioId AND p.method = 'tax withheld')`)
    .raw().get({ folioId }) as [Kobo, Kobo];
  return withheldKobo + addedKobo > mulRate(chargedKobo, WITHHELD_LIMIT_BP);
}

/** The tax on these bills, for one receipt. The certificate is used for it, and never for more than its amount. */
export function taxLot(
  { db, now, person, changed, refuse }: Writing & { refuse(code: "OTHER_AMOUNT" | "CERTIFICATE_USED", message: string, extra?: Extra): AppError },
  accountId: string, { number, amountKobo: certifiedKobo }: Certificate, parts: Lot["parts"],
): Lot {
  const taxKobo = parts.reduce((sum, { amountKobo }) => sum + amountKobo, 0);
  const key = number.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const known = db.prepare(`
    SELECT id, amount_kobo AS amountKobo, (
      SELECT coalesce(sum(a.amount_kobo), 0) FROM payment_allocations a JOIN payments p ON p.id = a.payment_id WHERE p.certificate_id = c.id) AS usedKobo
    FROM tax_certificates c WHERE account_id = ? AND number_key = ?`).get(accountId, key) as { id: string; amountKobo: Kobo; usedKobo: Kobo } | undefined;
  const usedKobo = known?.usedKobo ?? 0;
  if (known && usedKobo > 0 && known.amountKobo !== certifiedKobo) {
    throw refuse("OTHER_AMOUNT", `Certificate ${number} was entered before with ${formatNaira(known.amountKobo)} on it.`, { field: "certificate", details: { amountKobo: known.amountKobo } });
  }
  const leftKobo = certifiedKobo - usedKobo;
  if (taxKobo > leftKobo) {
    throw refuse("CERTIFICATE_USED", `Certificate ${number} has ${formatNaira(leftKobo)} left of its ${formatNaira(certifiedKobo)}.`, { field: "certificate", details: { leftKobo } });
  }
  const id = known?.id ?? crypto.randomUUIDv7();
  if (known?.amountKobo !== certifiedKobo) {
    const { version } = db.prepare(`
      INSERT INTO tax_certificates (id, account_id, number, number_key, amount_kobo, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET amount_kobo = excluded.amount_kobo, number = excluded.number, version = version + 1 RETURNING version`)
      .get(id, accountId, number, key, certifiedKobo, now, person.personId) as { version: number };
    const after = { accountId, number, amountKobo: certifiedKobo };
    changed({ topic: "bills", record: "taxCertificate", id, version, before: known ? { ...after, amountKobo: known.amountKobo } : null, after, central: after });
  }
  return { parts, payments: [{ amountKobo: taxKobo, method: "tax withheld", reference: number, certificateId: id }] };
}

/** A company's account, for a receipt that is for no single bill. */
export const accountOf = (accountId: string): Omit<Folio, "id"> & { id: null } => ({ id: null, number: "", bookingId: null, groupId: null, accountId, reference: "" });
