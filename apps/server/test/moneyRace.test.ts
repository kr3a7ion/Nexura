// Two programs at one database, each at the same moment as the other, a hundred times.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "vitest";
import { billMoney } from "../src/modules/finance/public.ts";
import { addBookings, addRooms, newDatabase, TODAY } from "./smallHotel.ts";
import { tempDir } from "./tempDir.ts";
import { startDesk } from "./twoDesks.ts";

const ROUNDS = 100;
const DESKS = ["A", "B"] as const;
type Desk = (typeof DESKS)[number];

async function openTwoDesks() {
  const dataDir = tempDir();
  const db = newDatabase(dataDir);
  addRooms(db, { Suite: ["501"] });
  addBookings(db, DESKS);
  db.prepare("UPDATE hotel SET business_date = ?").run(TODAY);
  for (const desk of DESKS) db.prepare("INSERT INTO folios (id, number, booking_id, created_at) VALUES (?, ?, ?, 0)").run(desk, `FO-${desk}`, desk);
  const programs = DESKS.map((name) => startDesk("runCommands.ts", path.join(dataDir, "hotel.db"), name));
  await Promise.all(programs.map(({ answer }) => answer()));
  /** Whoever is asked first has a small lead, so they take turns. */
  async function both(n: number, name: string, inputOf: (desk: Desk) => object): Promise<any[]> {
    const answers = Promise.all(programs.map(({ answer }) => answer()));
    for (const i of n % 2 ? [0, 1] : [1, 0]) programs[i]!.tell(JSON.stringify({ name, input: inputOf(DESKS[i]!) }));
    return (await answers).map((line) => JSON.parse(line));
  }
  return { db, both };
}

test("receipts and invoices from two programs have no number twice and none missing, also when some are refused", async () => {
  const { db, both } = await openTwoDesks();
  const given = { receipt: [] as string[], invoice: [] as string[] };
  let refused = 0;
  for (let n = 0; n < ROUNDS; n++) {
    await both(n, "finance.postCharge", (folioId) => ({ folioId, category: "Bar", description: "Beer", unitKobo: 1000, totalKobo: 1075 }));
    // Every third time one of them has not seen the last payment.
    const paid = await both(n, "finance.takePayment", (folioId) => (
      { folioId, payments: [{ amountKobo: 1075, method: "cash" }], dueKobo: n % 3 === 0 && folioId === "A" ? 1 : billMoney(db, { folioId }).dueKobo }));
    const invoiced = await both(n, "finance.issueInvoice", (folioId) => ({ folioId, totalKobo: n % 5 === 0 && folioId === "B" ? 1 : n % 5 === 1 && folioId === "B" ? 2150 : 1075 }));
    refused += [...paid, ...invoiced].filter((each) => each.refused === "BILL_CHANGED").length;
    given.receipt.push(...paid.flatMap(({ receiptNumber }) => receiptNumber ?? []));
    given.invoice.push(...invoiced.flatMap(({ invoiceNumber }) => invoiceNumber ?? []));
  }
  assert.equal(refused, 34 + 20);
  for (const [kind, prefix, count] of [["receipt", "RCT", ROUNDS * 2 - 34], ["invoice", "INV", ROUNDS * 2 - 20]] as const) {
    const expected = Array.from({ length: count }, (_, i) => `${prefix}-${String(i + 1).padStart(5, "0")}`);
    assert.deepEqual(given[kind].toSorted(), expected);
    assert.deepEqual(db.prepare("SELECT number FROM documents WHERE kind = ? ORDER BY n").pluck().all(kind), expected);
  }
  db.close();
});

test("of two programs that use the last of a company's credit, exactly one does", async () => {
  const { db, both } = await openTwoDesks();
  const winners = new Set<number>();
  for (let n = 0; n < ROUNDS; n++) {
    db.prepare(`
      INSERT INTO accounts (id, number, name, name_key, contact, address, tin, credit_limit_kobo, created_at, created_by, updated_at)
      VALUES (@id, @id, @id, @id, '', '', '', 1500, 0, 'test', 0)`).run({ id: `C${n}` });
    for (const desk of DESKS) {
      db.prepare("INSERT INTO folios (id, number, booking_id, account_id, created_at) VALUES (@id, @id, @desk, @accountId, 0)").run({ id: `${desk}${n}`, desk, accountId: `C${n}` });
    }
    const answers = await both(n, "finance.postCharge", (desk) => ({ folioId: `${desk}${n}`, category: "Bar", description: "Beer", unitKobo: 1000, totalKobo: 1075 }));
    winners.add(answers.findIndex(({ dueKobo }) => dueKobo === 1075));
    assert.deepEqual(answers.map(({ refused }) => refused ?? "done").sort(), ["OVER_CREDIT_LIMIT", "done"], `round ${n}`);
    assert.equal(billMoney(db, { accountId: `C${n}` }).dueKobo, 1075);
  }
  assert.deepEqual([...winners].sort(), [0, 1], "each of them won sometimes");
  db.close();
});
