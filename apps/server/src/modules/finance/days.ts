// A day in the books: what stops it from being closed, its journal, and the rooms sold.
import type { Blocker, JOURNAL_PARTS, JournalLine, LEDGER_ACCOUNTS } from "@hms/contract/finance/days";
import type { Kobo } from "@hms/contract/money";
import { timeOn } from "../../kernel/businessDate.ts";
import type { Db } from "../../kernel/db.ts";
import { addNights } from "../../kernel/nights.ts";

type Account = (typeof LEDGER_ACCOUNTS)[number];
type Part = (typeof JOURNAL_PARTS)[number];

/** Midnight at the end of the day. */
export const closesFrom = (day: string): number => timeOn(addNights(day, 1), "00:00");

/** What belongs to this day or an earlier one and is not dealt with. Later arrivals and departures don't hold it up. */
export function blockersOf(db: Db, day: string): Blocker[] {
  const look = (kind: Blocker["kind"], sql: string, upTo: string | number): Blocker => (
    { kind, items: db.prepare(sql).all(upTo) as Blocker["items"] });
  return [
    look("arrivals", `
      SELECT b.id, b.number || ', ' || g.name AS label FROM bookings b JOIN guests g ON g.id = b.guest_id
      WHERE b.status = 'confirmed' AND b.arrival <= ? ORDER BY b.arrival, b.number`, day),
    look("departures", `
      SELECT b.id, 'room ' || r.number || ', ' || g.name AS label FROM bookings b JOIN guests g ON g.id = b.guest_id JOIN rooms r ON r.id = b.room_id
      WHERE b.status = 'in house' AND b.departure <= ? ORDER BY r.number`, day),
    look("approvals", "SELECT id, number || ', ' || kind AS label FROM approvals WHERE status = 'waiting' AND folio_id IS NOT NULL AND asked_at < ? ORDER BY asked_at, number", closesFrom(day)),
  ].filter(({ items }) => items.length > 0);
}

const WORDS: Record<Blocker["kind"], readonly [one: string, many: string]> = {
  arrivals: ["guest has not arrived. Check them in, or mark a no-show", "guests have not arrived. Check them in, or mark a no-show"],
  departures: ["guest should have left. Check them out, or extend the stay", "guests should have left. Check them out, or extend the stay"],
  approvals: ["request waits for an answer", "requests wait for an answer"],
};

export const sayBlockers = (blockers: readonly Blocker[]): string =>
  blockers.map(({ kind, items }) => {
    const more = items.length > 3 ? ` and ${items.length - 3} more` : "";
    return `${items.length} ${WORDS[kind][items.length === 1 ? 0 : 1]} (${items.slice(0, 3).map(({ label }) => label).join("; ")}${more}).`;
  }).join(" ");

/** The nights until the end of this day that guests in the house have not been charged for. */
export const nightsToCharge = (db: Db, day: string) => db.prepare(`
  SELECT n.booking_id AS bookingId, n.night FROM room_nights n JOIN bookings b ON b.id = n.booking_id
  WHERE b.status = 'in house' AND n.charge = 'planned' AND n.night <= ? ORDER BY n.booking_id, n.night`).all(day) as { bookingId: string; night: string }[];

const REVENUE: Record<string, Account> = { Room: "rooms", Restaurant: "restaurant", Bar: "bar", Laundry: "laundry" };

function revenueOf({ kind, category }: { kind: string; category: string }): Account {
  if (kind === "vat") return "vat";
  if (kind === "room") return "rooms";
  if (kind === "discount") return "discounts";
  if (kind === "write-off") return "writeOffs";
  if (kind.endsWith("fee")) return "cancellations";
  return REVENUE[category] ?? "other";
}

const WHERE_MONEY_IS: Record<string, Account> = { cash: "cash", card: "card", transfer: "bank", "tax withheld": "withholdingTax" };
const OWED_BY = "CASE WHEN f.account_id IS NULL THEN 'guestLedger' ELSE 'companies' END";

/**
 * The day's journal, from what is dated on that day. Payments are added up apart from the bills they are on, so that part
 * balances only when nothing is missing. Lines that only move from one bill to another cancel out.
 */
export function journalOf(db: Db, day: string): JournalLine[] {
  const sums = new Map<string, Kobo>();
  /** Above zero is a debit. */
  function add(part: Part, account: Account, kobo: Kobo): void {
    const key = `${part} ${account}`;
    sums.set(key, (sums.get(key) ?? 0) + kobo);
  }
  const rows = (sql: string) => db.prepare(sql).all({ day }) as { account: Account; kind: string; category: string; method: string; isRefund: 0 | 1; isTakenBack: 0 | 1; kobo: Kobo }[];

  for (const row of rows(`
    SELECT ${OWED_BY} AS account, e.kind, e.category, sum(e.amount_kobo) AS kobo
    FROM folio_entries e JOIN folios f ON f.id = e.folio_id WHERE e.business_date = @day GROUP BY 1, 2, 3`)) {
    add("charges", row.account, row.kobo);
    add("charges", revenueOf(row), -row.kobo);
  }
  for (const { method, kobo } of rows("SELECT method, sum(amount_kobo) AS kobo FROM payments WHERE business_date = @day GROUP BY method")) {
    add("payments", WHERE_MONEY_IS[method]!, kobo);
  }
  for (const { account, isRefund, isTakenBack, kobo } of rows(`
    SELECT ${OWED_BY} AS account, a.refund_id IS NOT NULL AS isRefund, a.taken_back_id IS NOT NULL AS isTakenBack, sum(a.amount_kobo) AS kobo
    FROM payment_allocations a JOIN folios f ON f.id = a.folio_id WHERE a.business_date = @day GROUP BY 1, 2, 3`)) {
    add(isRefund ? "refunds" : "payments", account, -kobo);
    if (isRefund) add("refunds", "refundsToPay", kobo);
    if (isTakenBack) add("payments", "withholdingTax", kobo);
  }
  for (const { method, kobo } of rows("SELECT paid_method AS method, sum(amount_kobo) AS kobo FROM refunds WHERE business_date = @day GROUP BY paid_method")) {
    add("refunds", "refundsToPay", kobo);
    add("refunds", WHERE_MONEY_IS[method]!, -kobo);
  }
  const begunKobo = depositsInJournal(db) - depositsOn(db, day);
  add("deposits", "advanceDeposits", begunKobo);
  add("deposits", "guestLedger", -begunKobo);

  return [...sums].filter(([, kobo]) => kobo !== 0).map(([key, kobo]) => {
    const [part, account] = key.split(" ") as [Part, Account];
    return { part, account, debitKobo: Math.max(0, kobo), creditKobo: Math.max(0, -kobo) };
  });
}

/** Money on the bills of guests and groups on which nothing was charged yet. */
const depositsOn = (db: Db, day: string) => db.prepare(`
  SELECT coalesce(sum(a.amount_kobo), 0) FROM payment_allocations a JOIN folios f ON f.id = a.folio_id
  WHERE f.account_id IS NULL AND a.business_date <= @day
    AND NOT EXISTS (SELECT 1 FROM folio_entries e WHERE e.folio_id = f.id AND e.business_date <= @day)`).pluck().get({ day }) as Kobo;

const depositsInJournal = (db: Db) =>
  db.prepare("SELECT coalesce(sum(credit_kobo - debit_kobo), 0) FROM journal_lines WHERE account = 'advanceDeposits'").pluck().get() as Kobo;

/** What is owed on every bill together. A bill with too much paid on it takes nothing off. */
export const owedOn = (db: Db, day: string) => db.prepare(`
  SELECT coalesce(sum(kobo), 0) FROM (
    SELECT sum(kobo) AS kobo FROM (
      SELECT folio_id, amount_kobo AS kobo FROM folio_entries WHERE business_date <= @day
      UNION ALL SELECT folio_id, -amount_kobo FROM payment_allocations WHERE business_date <= @day)
    GROUP BY folio_id) WHERE kobo > 0`).pluck().get({ day }) as Kobo;

/** Every room that was not closed could be sold. A guest who left the same day has paid for the night. */
export const roomsOn = (db: Db, day: string) => db.prepare(`
  SELECT (SELECT count(*) FROM room_nights n JOIN bookings b ON b.id = n.booking_id WHERE n.night = @day AND n.charge <> 'dropped' AND b.status IN ('in house', 'departed')) AS sold,
         (SELECT count(*) FROM rooms r WHERE removed_at IS NULL AND NOT EXISTS (SELECT 1 FROM closed_nights WHERE room_id = r.id AND night = @day)) AS toSell`)
  .get({ day }) as { sold: number; toSell: number };

export const savedJournal = (db: Db, day: string) =>
  db.prepare("SELECT part, account, debit_kobo AS debitKobo, credit_kobo AS creditKobo FROM journal_lines WHERE day = ? ORDER BY rowid").all(day) as JournalLine[];
