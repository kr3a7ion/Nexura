import * as contract from "@hms/contract/finance/corrections";
import { addKobo, formatNaira, type Kobo } from "@hms/contract/money";
import type { BillLine } from "@hms/contract/finance/bills";
import { businessDate, checkOutDay } from "../../../kernel/businessDate.ts";
import type { Db } from "../../../kernel/db.ts";
import { owedNights } from "../../../kernel/roomNights.ts";
import { handle } from "../../../runner/handler.ts";
import { approvable, type Doing } from "../../approvals/public.ts";
import { mustBeWithinCredit } from "../accounts.ts";
import { linesOf, postedMoney } from "../bill.ts";
import { addDiscount, addWriteOff, mustNotBeBelowZero, staysOn, takenOffGroup, takenOffStay, voidLine, withVat } from "../corrections.ts";
import { postNights } from "../entries.ts";
import { findFolio, foliosOf, getFolio, isOpen, mustBeOpen } from "../folios.ts";
import { returnUnspent } from "../payments.ts";
import { findRefund } from "../refunds.ts";

const isWithinLimit = (db: Db, bookingId: string | null, folioId: string, amountKobo: Kobo) =>
  addKobo(bookingId === null ? takenOffGroup(db, folioId) : takenOffStay(db, bookingId), amountKobo) <= contract.DESK_LIMIT_KOBO;

export const giveDiscount = approvable(contract.giveDiscount, {
  kind: "discount",
  look({ folioId, amountKobo }, context) {
    const { db } = context;
    const { bookingId } = getFolio(context, folioId);
    const isFor = bookingId === null ? [null, ...staysOn(db, folioId)] : [bookingId];
    return {
      mustAsk: !isFor.every((each) => isWithinLimit(db, each, folioId, amountKobo)),
      folioId, subject: folioId, amountKobo, detail: `${formatNaira(amountKobo)} off the bill`,
    };
  },
  carryOut({ folioId, amountKobo, reason }, context, approvalId) {
    const folio = getFolio(context, folioId);
    mustBeOpen(context, folio);
    postOwed(context, folio.bookingId);
    addDiscount(context, folio, amountKobo, reason, approvalId);
    mustNotBeBelowZero(context, folio);
    returnTo(context, folio.bookingId);
  },
});

/** A guest about to check out may get a discount on nights that no day's close has put on the bill yet. */
function postOwed(context: Doing, bookingId: string | null): void {
  const { db, now } = context;
  if (!db.prepare("SELECT 1 FROM bookings WHERE id = ? AND status = 'in house'").get(bookingId)) return;
  postNights(context, bookingId!, owedNights(db, bookingId!, checkOutDay(db, now)));
}

/** A guest's money that a lower bill of a group or company no longer needs is the guest's again. */
function returnTo(context: Doing, bookingId: string | null): void {
  if (bookingId !== null) returnUnspent(context, foliosOf(context.db, bookingId)[0]);
}

const alwaysAsks = ({ kind }: BillLine) => kind === "cancellation fee" || kind === "no-show fee" || kind === "write-off";

function linesToVoid({ db, refuse }: Pick<Doing<typeof contract.voidCharge.refusals>, "db" | "refuse">, folioId: string, lineIds: readonly string[]): BillLine[] {
  const all = new Map(linesOf(db, folioId).map((line) => [line.id, line]));
  return lineIds.map((id) => {
    const line = all.get(id);
    if (!line?.counts) throw refuse("NO_SUCH_LINE", "A line you chose is no longer on this bill. Look at the bill again.");
    if (line.charge === "planned") throw refuse("NOT_CHARGED_YET", `${line.description} is not charged yet.`);
    if (line.invoiceNumber !== null) throw refuse("ON_AN_INVOICE", `${line.description} is on invoice ${line.invoiceNumber}. It needs a credit note first.`);
    return line;
  });
}

export const voidCharge = approvable(contract.voidCharge, {
  kind: "void",
  look({ folioId, lineIds, totalKobo: told }, context) {
    const { db, refuse } = context;
    const folio = getFolio(context, folioId);
    const lines = linesToVoid(context, folioId, lineIds);
    const totalKobo = addKobo(...lines.map(withVat));
    if (totalKobo !== told) throw refuse("PRICE_CHANGED", `These lines come to ${formatNaira(totalKobo)}.`, { details: { totalKobo } });
    const stays = Map.groupBy(lines, ({ bookingId }) => bookingId);
    return {
      mustAsk: !isOpen(db, folio) || lines.some(alwaysAsks)
        || [...stays].some(([bookingId, its]) => !isWithinLimit(db, bookingId, folioId, addKobo(...its.map(withVat)))),
      folioId, subject: lineIds.toSorted().join(), amountKobo: totalKobo,
      detail: `Take off ${lines.map((line) => `${line.description} ${formatNaira(withVat(line))}`).join(", ")}`,
    };
  },
  carryOut({ folioId, lineIds, reason }, context, approvalId) {
    const folio = getFolio(context, folioId);
    const lines = linesToVoid(context, folioId, lineIds);
    for (const line of lines) voidLine(context, folioId, line, reason, approvalId);
    mustNotBeBelowZero(context, folio);
    for (const bookingId of new Set(lines.map((line) => line.bookingId))) returnTo(context, bookingId);
    // Taking a discount back makes the bill higher.
    if (folio.accountId !== null) mustBeWithinCredit(context, folio.accountId, -addKobo(...lines.map(withVat)));
  },
});

export const writeOff = approvable(contract.writeOff, {
  kind: "write-off",
  look({ folioId, amountKobo }, context) {
    const { person, refuse } = context;
    getFolio(context, folioId);
    if (person.role !== "MGT" && person.role !== "FIN") throw refuse("NOT_YOURS", "Only Finance asks for a write-off.");
    return { mustAsk: true, folioId, subject: folioId, amountKobo, detail: `Write off ${formatNaira(amountKobo)} that is owed` };
  },
  carryOut({ folioId, amountKobo, reason }, context, approvalId) {
    const folio = getFolio(context, folioId);
    const mostKobo = Math.max(0, postedMoney(context.db, { folioId }).dueKobo);
    if (amountKobo > mostKobo) {
      throw context.refuse("TOO_MUCH", `Bill ${folio.number} owes ${formatNaira(mostKobo)} for what was charged. No more can be written off.`, { field: "amountKobo", details: { mostKobo } });
    }
    addWriteOff(context, folio, amountKobo, reason, approvalId);
  },
});

const markRefundPaid = handle(contract.markRefundPaid, ({ refundId, method, reference }, context) => {
  const { db, now, person, refuse, changed } = context;
  const refund = findRefund(db, refundId);
  if (!refund) throw refuse("NO_SUCH_REFUND", "There is no such refund.");
  const { bookingId, accountId } = findFolio(db, refund.folioId)!;
  const isInHouse = accountId === null && db.prepare("SELECT 1 FROM bookings WHERE id = ? AND status = 'in house'").get(bookingId) !== undefined;
  if (person.role !== "MGT" && person.role !== "FIN" && !(person.role === "FD" && isInHouse)) throw refuse("NOT_YOURS", "Finance pays this refund.");
  if (refund.paidAt !== null) throw refuse("ALREADY_PAID", `Refund ${refund.number} was already paid.`);
  if (method !== refund.method && method !== "transfer") {
    throw refuse("OTHER_METHOD", `This was paid by ${refund.method}. Give it back the same way, or by bank transfer.`, { field: "method" });
  }
  const paid = { paidMethod: method, paidReference: reference, businessDate: businessDate(db) };
  db.prepare(`
    UPDATE refunds SET paid_at = @now, paid_by = @by, paid_method = @paidMethod, paid_reference = @paidReference, business_date = @businessDate WHERE id = @refundId`)
    .run({ ...paid, now, by: person.personId, refundId });
  const { number, folioId, amountKobo } = refund;
  const before = { number, folioId, amountKobo, method: refund.method };
  const after = { ...before, ...paid };
  changed({ topic: "bills", record: "refund", id: refundId, version: 2, before, after, central: after });
  return {};
});

export const correctionHandlers = [giveDiscount, voidCharge, writeOff, markRefundPaid];
