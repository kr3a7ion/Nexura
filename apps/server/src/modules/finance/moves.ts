// Moving lines from one bill to another. A charge is answered on the one and added to the other. A night or an extra
// still to come only gets another bill.
import type { moveCharges } from "@hms/contract/finance/bills";
import { addKobo, formatNaira, subKobo, type Kobo } from "@hms/contract/money";
import type { Context } from "../../runner/handler.ts";
import { mustBeWithinCredit } from "./accounts.ts";
import { billMoney, linesOf } from "./bill.ts";
import { mustNotBeBelowZero } from "./corrections.ts";
import { addEntry } from "./entries.ts";
import { foliosOf, payerOf, type Folio } from "./folios.ts";
import { movePayments } from "./payments.ts";
import { isHighTax } from "./withheld.ts";

/**
 * Moves lines of one booking, all or none. `told` is what the screen said they come to. When they leave the guest's own
 * bill, what the guest has paid for them goes along, so the guest is not in credit and nobody pays twice.
 */
export function moveLines(
  context: Context<Omit<typeof moveCharges.refusals, "NO_SUCH_BILL" | "NOT_OPEN">>, bookingId: string, from: Folio, to: Folio, lineIds: readonly string[], told: Kobo,
): { totalKobo: Kobo; paidKobo: Kobo } {
  const { db, refuse } = context;
  const all = new Map(linesOf(db, from.id).filter(({ counts }) => counts).map((line) => [line.id, line]));
  const lines = lineIds.map((id) => {
    const line = all.get(id);
    if (!line) throw refuse("NO_SUCH_LINE", `A line you chose is no longer on bill ${from.number}. Look at the bill again.`);
    if (line.kind === "write-off") throw refuse("NO_SUCH_LINE", "A write-off stays on its bill.");
    if (line.bookingId !== bookingId) throw refuse("NOT_THEIR_BILL", `${line.description} is not for this guest.`);
    if (line.invoiceNumber !== null) throw refuse("ON_AN_INVOICE", `${line.description} is on invoice ${line.invoiceNumber}. It needs a credit note first.`);
    return line;
  });
  const totalKobo = addKobo(...lines.flatMap(({ amountKobo, vatKobo }) => [amountKobo, vatKobo]));
  if (totalKobo !== told) throw refuse("PRICE_CHANGED", `These lines now come to ${formatNaira(totalKobo)}.`, { details: { totalKobo } });

  // The booking's own bill is the one a night has when none is named.
  const billId = payerOf(to) === "guest" ? null : to.id;
  const nights = db.prepare("UPDATE room_nights SET bill_folio_id = ? WHERE 'night:' || booking_id || ':' || night = ? AND booking_id = ?");
  const extras = db.prepare("UPDATE booking_extras SET bill_folio_id = ? WHERE 'extra:' || booking_id || ':' || position = ? AND booking_id = ?");
  for (const line of lines) {
    if (line.charge === "planned") (line.kind === "room" ? nights : extras).run(billId, line.id, bookingId);
    else {
      addEntry(context, from.id, { ...line, amountKobo: subKobo(0, line.amountKobo), vatKobo: subKobo(0, line.vatKobo) }, { answers: line.id });
      addEntry(context, to.id, line, { movedFrom: line.id });
    }
  }
  // Otherwise a discount could stay behind when what it was given for has gone.
  for (const folio of [from, to]) mustNotBeBelowZero(context, folio);
  // Otherwise the same charges could be settled with tax again and again, a part on each bill.
  if (lines.some(({ charge }) => charge === "posted") && isHighTax(db, from.id, 0)) {
    throw refuse("TAX_TOO_HIGH", `The tax withheld on bill ${from.number} would be more than 10% of what stays on it. Take that tax back first.`);
  }
  const overpaidKobo = Math.max(0, subKobo(0, billMoney(db, { folioId: from.id }).dueKobo));
  const paidKobo = movePayments(context, foliosOf(db, bookingId)[0], from, to, payerOf(from) === "guest" ? Math.min(overpaidKobo, totalKobo) : totalKobo);
  // Between two orders of one company its debt stays the same.
  if (to.accountId !== null && to.accountId !== from.accountId) mustBeWithinCredit(context, to.accountId, subKobo(totalKobo, paidKobo));
  return { totalKobo, paidKobo };
}
