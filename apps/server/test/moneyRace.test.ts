// Two programs at one database, each at the same moment as the other, a hundred times.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "vitest";
import { billMoney } from "../src/modules/finance/public.ts";
import { atDesk } from "./desk.ts";
import { newDatabase } from "./newDatabase.ts";
import { addBookings, addRooms, TODAY } from "./smallHotel.ts";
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
  async function both(n: number, name: string | ((desk: Desk) => string), inputOf: (desk: Desk) => object): Promise<any[]> {
    const answers = Promise.all(programs.map(({ answer }) => answer()));
    for (const i of n % 2 ? [0, 1] : [1, 0]) programs[i]!.tell(JSON.stringify({ name: typeof name === "string" ? name : name(DESKS[i]!), input: inputOf(DESKS[i]!) }));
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

test("invoices and credit notes from two programs at once have no number twice and none missing, and a line is credited once", async () => {
  const { db, both } = await openTwoDesks();
  const given = { invoice: [] as string[], "credit note": [] as string[] };
  const keep = (answers: any[]) => {
    given.invoice.push(...answers.flatMap(({ invoiceNumber }) => invoiceNumber ?? []));
    given["credit note"].push(...answers.flatMap(({ creditNoteNumber }) => creditNoteNumber ?? []));
  };
  const last = (folioId: string) => {
    const [invoiceId, lineId] = db.prepare("SELECT d.id, i.entry_id FROM documents d JOIN invoice_entries i ON i.invoice_id = d.id WHERE d.folio_id = ? AND d.kind = 'invoice' ORDER BY d.n DESC LIMIT 1").raw().get(folioId) as string[];
    return { invoiceId, lineIds: [lineId], totalKobo: 1075, reason: "Wrong name" };
  };
  const post = (n: number) => both(n, "finance.postCharge", (folioId) => ({ folioId, category: "Bar", description: "Beer", unitKobo: 1000, totalKobo: 1075 }));
  const winners = new Set<number>();
  for (let n = 0; n < ROUNDS / 2; n++) {
    const issuer = DESKS[n % 2]!;
    const other = DESKS[1 - (n % 2)]!;
    await post(n);
    keep(await both(n, "finance.issueInvoice", (folioId) => ({ folioId, totalKobo: 1075 })));
    await both(n, "finance.postCharge", () => ({ folioId: issuer, category: "Bar", description: "Beer", unitKobo: 1000, totalKobo: 1075 }));
    const mixed = await both(n, (desk) => (desk === issuer ? "finance.issueInvoice" : "finance.creditInvoice"), (desk) => (desk === issuer ? { folioId: issuer, totalKobo: 2150 } : last(other)));
    assert.deepEqual(mixed.map(({ refused }) => refused), [undefined, undefined], `round ${n}`);
    keep(mixed);
    await both(n, "finance.issueInvoice", () => ({ folioId: other, totalKobo: 1075 })).then(keep);
    const contested = last(other);
    const answers = await both(n, "finance.creditInvoice", () => contested);
    assert.deepEqual(answers.map(({ refused }) => refused ?? "done").sort(), ["NO_SUCH_LINE", "done"], `round ${n}`);
    winners.add(answers.findIndex(({ refused }) => !refused));
    keep(answers);
    keep(await both(n, "finance.issueInvoice", () => ({ folioId: other, totalKobo: 1075 })));
  }
  for (const [kind, prefix, count] of [["invoice", "INV", ROUNDS / 2 * 5], ["credit note", "CN", ROUNDS]] as const) {
    const expected = Array.from({ length: count }, (_, i) => `${prefix}-${String(i + 1).padStart(5, "0")}`);
    assert.deepEqual(given[kind].toSorted(), expected);
    assert.deepEqual(db.prepare("SELECT number FROM documents WHERE kind = ? ORDER BY n").pluck().all(kind), expected);
  }
  assert.deepEqual([...winners].sort(), [0, 1], "each of them won sometimes");
  db.close();
});

test("of two programs that use the last of a company's credit, exactly one does", async () => {
  const { db, both } = await openTwoDesks();
  const addAccount = db.prepare(`
    INSERT INTO accounts (id, number, name, name_key, contact, address, tin, credit_limit_kobo, created_at, created_by, updated_at)
    VALUES (@id, @id, @id, @id, '', '', '', 1500, 0, 'test', 0)`);
  const addFolio = db.prepare("INSERT INTO folios (id, number, booking_id, account_id, created_at) VALUES (@id, @id, @desk, @accountId, 0)");
  db.transaction(() => {
    for (let n = 0; n < ROUNDS; n++) {
      addAccount.run({ id: `C${n}` });
      for (const desk of DESKS) addFolio.run({ id: `${desk}${n}`, desk, accountId: `C${n}` });
    }
  })();
  const winners = new Set<number>();
  for (let n = 0; n < ROUNDS; n++) {
    const answers = await both(n, "finance.postCharge", (desk) => ({ folioId: `${desk}${n}`, category: "Bar", description: "Beer", unitKobo: 1000, totalKobo: 1075 }));
    winners.add(answers.findIndex(({ dueKobo }) => dueKobo === 1075));
    assert.deepEqual(answers.map(({ refused }) => refused ?? "done").sort(), ["OVER_CREDIT_LIMIT", "done"], `round ${n}`);
    assert.equal(billMoney(db, { accountId: `C${n}` }).dueKobo, 1075);
  }
  assert.deepEqual([...winners].sort(), [0, 1], "each of them won sometimes");
  db.close();
});

test("of two programs, one gives the last discount the desk may, one approves, and one hands the refund over", async () => {
  const { db, both } = await openTwoDesks();
  db.prepare("INSERT INTO staff (id, name, job_title, department, level, created_at, updated_at) VALUES ('clerk', 'Clerk', '', 'Front Desk', 'Staff', 0, 0)").run();
  const clerk = atDesk(db, "clerk", "RSV");
  const stays = Array.from({ length: ROUNDS / 2 }, (_, n) => `S${n}`);
  addBookings(db, stays);
  db.prepare("UPDATE bookings SET status = 'in house'").run();
  db.prepare("INSERT INTO folios (id, number, booking_id, created_at) SELECT id, id, id, 0 FROM bookings WHERE id LIKE 'S%'").run();
  const winners = new Set<number>();
  /** Which desk did it. The other must be refused with this. */
  const oneOf = async (n: number, name: string, input: object, refused: string) => {
    const answers = await both(n, name, () => input);
    assert.deepEqual(answers.map((each) => each.refused).sort(), [refused, undefined], `${name}, round ${n}`);
    winners.add(answers.findIndex((each) => !each.refused));
  };
  for (const [n, id] of stays.entries()) {
    clerk.run("finance.postCharge", { folioId: id, category: "Bar", description: "Wine", unitKobo: 2_000_000, totalKobo: 2_150_000 });
    const discount = (amountKobo: number) => ({ folioId: id, amountKobo, reason: "Loyal guest" });
    const given = await both(n, "finance.giveDiscount", () => discount(300_000));
    assert.equal(given.filter(({ approvalId }) => approvalId === null).length, 1, "together they are above the limit");
    // The same command, so it takes the place of the one that waits.
    await oneOf(n, "approvals.approve", clerk.run("finance.giveDiscount", discount(1_000_000)), "ALREADY_DECIDED");
    clerk.run("finance.takePayment", { folioId: id, payments: [{ amountKobo: 1_000_000, method: "cash" }], dueKobo: 850_000 });
    await oneOf(n, "approvals.approve", clerk.run("finance.askRefund", { folioId: id, amountKobo: 150_000, reason: "Paid too much" }), "ALREADY_DECIDED");
    const { refunds, dueKobo } = clerk.read("finance.bill", { folioId: id }).bill;
    assert.deepEqual([refunds.length, dueKobo], [1, 0]);
    await oneOf(n, "finance.markRefundPaid", { refundId: refunds[0].id, method: "cash" }, "ALREADY_PAID");
  }
  assert.deepEqual([...winners].sort(), [0, 1], "each of them won sometimes");
  db.close();
});
