// Company accounts, tax withheld, credit notes, write-offs and the journal of a whole month.
import assert from "node:assert/strict";
import { LEDGER_ACCOUNTS, type JournalLine } from "@hms/contract/finance/days";
import { test } from "vitest";
import { addNights } from "../src/kernel/nights.ts";
import { openForCorrections } from "./correctionHotel.ts";
import { atDesk } from "./desk.ts";
import { VAT } from "./groupHotel.ts";
import { at, openForStays } from "./stayHotel.ts";

const NIGHT = VAT(3_500_000);
const sum = (items: readonly number[]) => items.reduce((a, b) => a + b, 0);
const transfer = (amountKobo: number) => ({ amountKobo, method: "transfer", reference: "TRF 9" });

/** A company that had a three-night stay, charged and invoiced, and a second bill with one night. */
async function openWithDebts(termsDays?: number) {
  const hotel = await openForCorrections();
  const { server, finance, desk, owner, stay, toCompany, postStay, billOf, night, accountId } = hotel;
  if (termsDays !== undefined) await finance.do("finance.changeAccount", { accountId, version: 1, name: "Zuma Ltd", contact: "Desk", creditLimitKobo: 90_000_000, termsDays });
  const billed = async (nights: number, reference: string) => {
    const { bookingId } = await stay({ nights });
    const { folioId } = await desk.do("finance.billCompany", await toCompany(bookingId, { reference }));
    postStay(bookingId, night(0), night(nights));
    return folioId as string;
  };
  const invoice = async (folioId: string) =>
    (await finance.do("finance.issueInvoice", { folioId, totalKobo: (await billOf(folioId)).toInvoiceKobo })) as { invoiceId: string; invoiceNumber: string };
  const account = async () => (await owner.read("finance/accounts")).body.items.find(({ id }: any) => id === accountId);
  const first = await billed(3, "PO-1");
  const second = await billed(1, "PO-2");
  const due = async (folioId: string) => (await billOf(folioId)).dueKobo;
  const agesOn = async (n: number) => {
    server.db.exec("DROP TRIGGER IF EXISTS hotel_next_day");
    server.db.prepare("UPDATE hotel SET business_date = ?").run(night(n));
    return Object.values((await account()).ages);
  };
  const taxOf = (folioId: string, amountKobo: number, certificate: object, choices: object = {}) => ({ folioId, amountKobo, certificate, reason: "Certificate came", ...choices });
  const taxOn = async (folioId: string) => (await billOf(folioId)).payments.filter(({ method }) => method === "tax withheld");
  return { ...hotel, first, second, invoice, account, due, agesOn, taxOf, taxOn };
}

test("one receipt covers many bills of a company and the tax it withheld, and never more than is owed", async () => {
  const { finance, accountId, first, second, due, account, documentOf, billOf, stay, server, owner } = await openWithDebts();
  const input = { accountId, payments: [transfer(NIGHT * 2)], certificate: { number: "WHT/26/001", amountKobo: 70_000 }, bills: [
    { folioId: first, paidKobo: NIGHT, withheldKobo: 70_000, dueKobo: NIGHT * 3 }, { folioId: second, paidKobo: NIGHT, dueKobo: NIGHT },
  ] };
  const refused = (change: object) => finance.refused("finance.receiveOnAccount", { ...input, ...change });
  const only = (folioId: string, paidKobo: number, dueKobo: number) => ({ certificate: null, payments: [transfer(paidKobo)], bills: [{ folioId, paidKobo, dueKobo }] });
  assert.equal(await refused({ accountId: "nobody" }), "NO_SUCH_ACCOUNT");
  assert.equal(await refused({ payments: [transfer(NIGHT)] }), "INVALID_INPUT", "both sides must be the same");
  for (const certificate of [null, { number: " - ", amountKobo: 70_000 }]) assert.equal(await refused({ certificate }), "INVALID_INPUT", "tax counts only with its certificate");
  assert.equal(await refused({ bills: [{ folioId: first, paidKobo: NIGHT * 2, dueKobo: NIGHT * 3 }] }), "INVALID_INPUT", "and a certificate only with tax");
  assert.equal(await refused(only((await stay()).folioId, 5, NIGHT)), "NOT_THEIR_BILL");
  assert.equal(await refused(only(second, NIGHT + 1, NIGHT)), "TOO_MUCH");
  assert.equal(await refused(only(second, NIGHT, NIGHT - 1)), "BILL_CHANGED");
  assert.deepEqual([await due(first), await due(second)], [NIGHT * 3, NIGHT], "a refused payment leaves nothing");

  const { receiptId, receiptNumber } = await finance.do("finance.receiveOnAccount", input);
  const receipt = await documentOf(receiptId);
  assert.deepEqual([receipt.number, receipt.to.name, receipt.amountKobo, receipt.totalKobo, receipt.paidKobo, receipt.dueKobo, receipt.purpose],
    [receiptNumber, "Zuma Ltd", NIGHT * 2 + 70_000, NIGHT * 4, NIGHT * 2 + 70_000, NIGHT * 2 - 70_000, "part payment"]);
  assert.deepEqual(receipt.payments.map(({ method, reference, amountKobo }: any) => [method, reference, amountKobo]), [["tax withheld", "WHT/26/001", 70_000], ["transfer", "TRF 9", NIGHT * 2]]);
  assert.deepEqual(receipt.bills.map(({ reference, amountKobo }: any) => [reference, amountKobo]), [["PO-1", NIGHT + 70_000], ["PO-2", NIGHT]]);
  assert.deepEqual([await due(first), await due(second), (await account()).owedKobo], [NIGHT * 2 - 70_000, 0, NIGHT * 2 - 70_000]);
  const paidOn = async (folioId: string) => (await billOf(folioId)).payments.map(({ method, amountKobo, cameFrom }) => [method, amountKobo, cameFrom]);
  assert.deepEqual([await paidOn(first), await paidOn(second)], [[["tax withheld", 70_000, null], ["transfer", NIGHT, null]], [["transfer", NIGHT, null]]]);
  const [listed] = (await owner.read("finance/documents?kind=receipt")).body.items;
  assert.deepEqual([listed.number, listed.folioNumber, listed.to], [receiptNumber, null, "Zuma Ltd"]);
  assert.equal(await finance.refused("finance.takePayment", { folioId: first, payments: [transfer(NIGHT * 2 - 69_999)], dueKobo: NIGHT * 2 - 70_000 }), "TOO_MUCH", "nor at the bill itself");
  assert.equal(server.db.prepare("SELECT count(*) FROM payments").pluck().get(), 2);
});

test("only Finance and managers take a company's money, credit an invoice or write something off, whatever screens others have", async () => {
  const { server, accountId, first, invoice } = await openWithDebts();
  const { invoiceId } = await invoice(first);
  const { run } = atDesk(server.db, server.db.prepare("SELECT id FROM staff").pluck().get() as string, "FD");
  for (const [name, input] of [
    ["receiveOnAccount", { accountId, payments: [transfer(1)], bills: [{ folioId: first, paidKobo: 1, dueKobo: NIGHT * 3 }] }],
    ["recordWithheld", { folioId: first, amountKobo: 1, certificate: { number: "W1", amountKobo: 1 }, reason: "Certificate" }],
    ["takeBackWithheld", { folioId: first, paymentId: "x", reason: "Wrong" }],
    ["creditInvoice", { invoiceId, lineIds: ["x"], totalKobo: 1, reason: "Wrong" }], ["writeOff", { folioId: first, amountKobo: 1, reason: "Gone" }],
  ] as const) assert.throws(() => run(`finance.${name}`, input), { code: "NOT_YOURS" }, name);
});

test("tax that was withheld is never given back as money", async () => {
  const { finance, accountId, second, approve, ask, voidOf, refund, billOf } = await openWithDebts();
  await finance.do("finance.receiveOnAccount", { accountId, payments: [transfer(NIGHT - 70_000)], certificate: { number: "W1", amountKobo: 70_000 }, bills: [{ folioId: second, paidKobo: NIGHT - 70_000, withheldKobo: 70_000, dueKobo: NIGHT }] });
  await approve(await ask("finance.voidCharge", await voidOf(second)));
  const { body } = await finance.send("finance.askRefund", { folioId: second, amountKobo: NIGHT, reason: "Never stayed" });
  assert.deepEqual([body.error.code, body.error.details], ["TOO_MUCH", { mostKobo: NIGHT - 70_000 }]);
  await approve(await refund(second, NIGHT - 70_000, finance));
  assert.deepEqual((await billOf(second)).refunds.map(({ method, amountKobo }) => [method, amountKobo]), [["transfer", NIGHT - 70_000]]);
});

test("what a company owes is counted by how late each invoice is, and an invoice keeps the day it told", async () => {
  const { finance, accountId, first, second, invoice, account, documentOf, night, charge, desk, owner, agesOn } = await openWithDebts(14);
  const { invoiceId } = await invoice(first);
  assert.equal((await documentOf(invoiceId)).dueOn, night(14));
  await finance.do("finance.changeAccount", { accountId, version: 2, name: "Zuma Ltd", contact: "Desk", creditLimitKobo: 90_000_000, termsDays: 0 });
  assert.equal((await documentOf(invoiceId)).dueOn, night(14));
  await invoice(second);
  const bar = { category: "Bar" };
  await charge(second, 100_000, bar, desk);
  assert.deepEqual(await agesOn(0), [VAT(100_000), NIGHT * 4, 0, 0, 0, 0], "due today is not late");
  assert.deepEqual(await agesOn(1), [VAT(100_000), NIGHT * 3, NIGHT, 0, 0, 0]);
  assert.deepEqual(await agesOn(14), [VAT(100_000), NIGHT * 3, NIGHT, 0, 0, 0]);
  assert.deepEqual(await agesOn(31), [VAT(100_000), 0, NIGHT * 3, NIGHT, 0, 0]);
  assert.deepEqual(await agesOn(90), [VAT(100_000), 0, 0, 0, NIGHT * 4, 0]);
  assert.deepEqual(await agesOn(105), [VAT(100_000), 0, 0, 0, 0, NIGHT * 4]);

  const list = async (query: string) => (await owner.read(`finance/invoices?${query}`)).body;
  const page = await list("show=owing&limit=1");
  assert.deepEqual([page.items[0].number, (await list(`show=companies&limit=1&after=${page.next}`)).items[0].number], ["INV-00002", "INV-00001"]);
  await finance.do("finance.receiveOnAccount", { accountId, payments: [transfer(NIGHT)], bills: [{ folioId: second, paidKobo: NIGHT, dueKobo: NIGHT + VAT(100_000) }] });
  assert.deepEqual((await list("show=owing")).items.map(({ number, dueKobo }: any) => [number, dueKobo]), [["INV-00001", NIGHT * 3]]);
});

test("one person can settle at most a tenth of what was charged on a bill as tax withheld", async () => {
  const { finance, owner, manager, accountId, first, second, due, approve, ask, taxOf, taxOn, charge, stay, postStay, toCompany, night, desk, linesOn, requests, server } = await openWithDebts();
  const most = 350_000;
  const receive = (withheldKobo: number, number: string) => ({ accountId, payments: [], certificate: { number, amountKobo: NIGHT }, bills: [{ folioId: second, withheldKobo, dueKobo: NIGHT }] });
  assert.equal(await finance.refused("finance.receiveOnAccount", receive(NIGHT, "W1")), "TAX_TOO_HIGH", "a whole debt");
  assert.equal(await finance.refused("finance.receiveOnAccount", receive(most + 1, "W1")), "TAX_TOO_HIGH");
  await finance.do("finance.receiveOnAccount", receive(most, "W1"));
  assert.equal(await due(second), NIGHT - most);

  // All tax on the bill counts together, and nobody says yes to their own request.
  const more = taxOf(second, 1, { number: "W2", amountKobo: 5 });
  const asked = await ask("finance.recordWithheld", more, finance);
  assert.equal(await due(second), NIGHT - most, "nothing happens until the yes");
  assert.equal(await finance.refused("approvals.approve", { approvalId: asked! }), "NOT_YOURS");
  const own = await ask("finance.recordWithheld", taxOf(second, 2, { number: "W2", amountKobo: 5 }), manager);
  assert.equal(await manager.refused("approvals.approve", { approvalId: own! }), "SAME_PERSON");
  assert.equal((await approve(own, owner)).status, "approved");
  assert.equal(await due(second), NIGHT - most - 2);
  assert.deepEqual((await requests(second)).map(({ kind, status }) => [kind, status]), [["tax withheld", "approved"], ["tax withheld", "replaced"]]);
  assert.equal(await ask("finance.recordWithheld", taxOf(first, 1_050_000, { number: "W3", amountKobo: 2_000_000 }), finance), null, "a small one is done at once");
  assert.equal(await finance.refused("finance.recordWithheld", taxOf(first, NIGHT * 3, { number: "W4", amountKobo: NIGHT * 3 })), "TOO_MUCH", "never more than is owed");
  assert.equal(await finance.refused("finance.recordWithheld", taxOf("nothing", 1, { number: "W4", amountKobo: 1 })), "NO_SUCH_BILL");
  const { folioId } = await stay();
  await charge(folioId, 100_000);
  assert.equal(await finance.refused("finance.recordWithheld", taxOf(folioId, 1, { number: "W4", amountKobo: 1 })), "NOT_A_COMPANY");

  // The charges can't go to another bill, to be settled with tax there once more.
  const { bookingId } = await stay({ nights: 1 });
  const from = await desk.do("finance.billCompany", await toCompany(bookingId, { reference: "PO-8" }));
  postStay(bookingId, night(0), night(1));
  const guests = server.db.prepare("SELECT id FROM folios WHERE booking_id = ? AND account_id IS NULL").pluck().get(bookingId);
  await finance.do("finance.recordWithheld", taxOf(from.folioId, 1, { number: "W5", amountKobo: 1 }));
  const back = { folioId: from.folioId, toFolioId: guests, ...await linesOn(from.folioId) };
  assert.equal(await finance.refused("finance.moveCharges", back), "TAX_TOO_HIGH");
  await approve(await ask("finance.takeBackWithheld", { folioId: from.folioId, paymentId: (await taxOn(from.folioId))[0]!.id, reason: "Wrong bill" }, finance));
  await finance.do("finance.moveCharges", back);
  assert.equal(await due(from.folioId), 0);
});

test("a certificate covers several bills of its company, and together never more than its amount", async () => {
  const { finance, accountId, first, second, due, ask, taxOf, openAccount, stay, desk, toCompany, postStay, night, server } = await openWithDebts();
  const receive = (number: string, amountKobo: number, one: number, two: number) => finance.send("finance.receiveOnAccount", { accountId, payments: [], certificate: { number, amountKobo },
    bills: [{ folioId: first, withheldKobo: one, dueKobo: NIGHT * 3 }, { folioId: second, withheldKobo: two, dueKobo: NIGHT }] });
  const tooMuch = (await receive("WHT/26/7", 200_000, 150_000, 50_001)).body.error;
  assert.deepEqual([tooMuch.code, tooMuch.details], ["CERTIFICATE_USED", { leftKobo: 200_000 }]);
  assert.equal((await receive("WHT/26/7", 200_000, 100_000, 50_000)).status, 200);
  assert.deepEqual([await due(first), await due(second)], [NIGHT * 3 - 100_000, NIGHT - 50_000]);
  const again = async (amountKobo: number, number: string, certified: number, folioId = second) => (await finance.send("finance.recordWithheld", taxOf(folioId, amountKobo, { number, amountKobo: certified }))).body;
  assert.deepEqual((await again(50_001, "wht 26-7", 200_000)).error.details, { leftKobo: 50_000 }, "however it is typed");
  const other = (await again(1, "WHT/26/7", 900_000)).error;
  assert.deepEqual([other.code, other.details], ["OTHER_AMOUNT", { amountKobo: 200_000 }]);
  assert.equal((await again(50_000, "wht 26-7", 200_000)).approvalId, null);
  assert.equal((await again(1, "WHT/26/7", 200_000)).error.code, "CERTIFICATE_USED");

  // Another company may have a certificate with the same number.
  const { bookingId } = await stay({ nights: 1 });
  const { folioId } = await desk.do("finance.billCompany", await toCompany(bookingId, { accountId: await openAccount({ name: "Aso Ltd" }) }));
  postStay(bookingId, night(0), night(1));
  assert.equal((await again(50_000, "WHT/26/7", 50_000, folioId)).approvalId, null);
  assert.notEqual(await ask("finance.recordWithheld", taxOf(second, NIGHT - 100_000, { number: "W9", amountKobo: NIGHT }), finance), null);
  const { db } = server;
  const payment = db.prepare("SELECT payment_id FROM payment_allocations WHERE folio_id = ?").pluck().get(folioId);
  const day = db.prepare("SELECT business_date FROM hotel").pluck().get();
  db.prepare("INSERT INTO payments SELECT 'x', 5, method, reference, business_date, 0, created_by, receipt_id, certificate_id FROM payments WHERE id = ?").run(payment);
  assert.throws(() => db.prepare("INSERT INTO payment_allocations (id, payment_id, folio_id, amount_kobo, business_date, created_at, created_by) SELECT 'x', 'x', ?, 5, ?, 0, created_by FROM payments WHERE id = 'x'").run(folioId, day), /at most its amount/);
  assert.throws(() => db.prepare("UPDATE tax_certificates SET amount_kobo = 1").run(), /never changes/);
});

test("tax withheld that was entered by mistake is taken back with someone else's yes, in the books too", async () => {
  const { finance, owner, first, second, due, approve, ask, voidOf, taxOf, taxOn, account, accountId, night, server, billOf } = await openWithDebts();
  await finance.do("finance.recordWithheld", taxOf(second, 300_000, { number: "W1", amountKobo: 300_000 }));
  const [tax] = await taxOn(second);
  const input = { folioId: second, paymentId: tax!.id, reason: "Typed wrong" };
  assert.equal(await finance.refused("finance.takeBackWithheld", { ...input, folioId: first }), "NO_SUCH_TAX");
  await finance.do("finance.takePayment", { folioId: second, payments: [transfer(1)], dueKobo: NIGHT - 300_000 });
  const money = (await billOf(second)).payments.find(({ method }) => method === "transfer")!;
  assert.equal(await finance.refused("finance.takeBackWithheld", { ...input, paymentId: money.id }), "NO_SUCH_TAX", "money goes back as a refund");
  // After a void there is less to pay than was withheld.
  await approve(await ask("finance.voidCharge", await voidOf(second)));
  assert.equal(await due(second), -300_001);
  const asked = await ask("finance.takeBackWithheld", input, finance);
  assert.equal(await due(second), -300_001, "always with a yes");
  assert.equal(await finance.refused("approvals.approve", { approvalId: asked! }), "NOT_YOURS");
  assert.equal((await approve(asked)).status, "approved");
  assert.deepEqual([await due(second), await taxOn(second), (await account()).owedKobo], [-1, [], NIGHT * 3 - 1]);
  assert.equal(await finance.refused("finance.takeBackWithheld", input), "NO_SUCH_TAX", "once");

  const day = (await owner.read("finance/openDay")).body.day;
  const on = (name: string) => sum(day.journal.filter(({ account }: any) => account === name).map(({ debitKobo, creditKobo }: any) => debitKobo - creditKobo));
  assert.deepEqual([on("withholdingTax"), on("companies"), on("bank")], [0, NIGHT - 1, 1], "the first night is the only one on these books yet");
  const { statement } = (await owner.read(`finance/statement?accountId=${accountId}&from=${night(-1)}&until=${night(30)}`)).body;
  assert.equal(statement.closingKobo, NIGHT * 3 - 1);

  assert.throws(() => server.db.prepare("INSERT INTO payment_allocations (id, payment_id, folio_id, amount_kobo, business_date, created_at, created_by) SELECT 'x', payment_id, folio_id, 300000, business_date, 0, created_by FROM payment_allocations WHERE taken_back_id IS NOT NULL").run(), /given out once/, "and the old entry never comes back");
  // The certificate is free again, and its amount can be put right now.
  await finance.do("finance.recordWithheld", taxOf(first, 310_000, { number: "W1", amountKobo: 310_000 }));
  assert.equal(await due(first), NIGHT * 3 - 310_000);
});

test("an old debt stays old when its lines are invoiced again", async () => {
  const { finance, accountId, first, second, invoice, agesOn, linesOn, documentOf, charge, desk, night } = await openWithDebts(14);
  const { invoiceId } = await invoice(first);
  const old = [NIGHT, 0, 0, 0, 0, NIGHT * 3];
  assert.deepEqual(await agesOn(105), old);
  await finance.do("finance.creditInvoice", { invoiceId, ...await linesOn(first), reason: "Wrong address" });
  assert.deepEqual(await agesOn(105), old, "on no invoice for now");
  const again = await documentOf((await invoice(first)).invoiceId);
  assert.deepEqual([again.dueOn, again.lines[0].dueOn], [night(14), night(14)], "the paper says the same");
  assert.deepEqual(await agesOn(105), old);

  // With a new charge beside them, and a part paid: what was due first is paid first.
  await finance.do("finance.creditInvoice", { invoiceId: (await documentOfLast()).id, ...await linesOn(first), reason: "Wrong address" });
  await charge(first, 100_000, { category: "Bar" }, desk);
  const mixed = await documentOf((await invoice(first)).invoiceId);
  assert.deepEqual([mixed.dueOn, mixed.lines.map(({ dueOn }: any) => dueOn ?? null)], [night(119), [night(14), night(14), night(14), null]]);
  assert.deepEqual(await agesOn(105), [NIGHT, VAT(100_000), 0, 0, 0, NIGHT * 3]);
  await finance.do("finance.receiveOnAccount", { accountId, payments: [transfer(NIGHT)], bills: [{ folioId: first, paidKobo: NIGHT, dueKobo: NIGHT * 3 + VAT(100_000) }] });
  assert.deepEqual(await agesOn(105), [NIGHT, VAT(100_000), 0, 0, 0, NIGHT * 2]);
  await invoice(second);
  assert.deepEqual(await agesOn(105), [0, VAT(100_000) + NIGHT, 0, 0, 0, NIGHT * 2], "a first invoice is as new as it is");

  async function documentOfLast() { return (await finance.read("finance/invoices?show=owing")).body.items[0]; }
});

test("an old debt stays old on another bill of the same company", async () => {
  const { finance, desk, server, first, second, invoice, agesOn, linesOn, toCompany, billOf } = await openWithDebts(0);
  await invoice(second);
  const { invoiceId } = await invoice(first);
  assert.deepEqual(await agesOn(100), [0, 0, 0, 0, 0, NIGHT * 4]);
  await finance.do("finance.creditInvoice", { invoiceId, ...await linesOn(first), reason: "Wrong order" });
  const bookingId = (await billOf(first)).bookingId!;
  const guests = server.db.prepare("SELECT id FROM folios WHERE booking_id = ? AND account_id IS NULL").pluck().get(bookingId) as string;
  await finance.do("finance.moveCharges", { folioId: first, toFolioId: guests, ...await linesOn(first) });
  const { folioId } = await desk.do("finance.billCompany", await toCompany(bookingId, { reference: "PO-9" }));
  await invoice(folioId);
  assert.deepEqual(await agesOn(100), [0, 0, 0, 0, 0, NIGHT * 4]);
});

test("the front desk reads the names of companies, and not what they owe or for whom", async () => {
  const { front, finance, accountId } = await openForStays();
  assert.equal((await front.read("finance/accounts")).body.error.code, "NOT_ALLOWED");
  assert.deepEqual((await front.read("finance/accountNames")).body.items, [{ id: accountId, number: "CL-001", name: "Zuma Ltd" }]);
  assert.equal((await finance.read("finance/accounts")).status, 200);
});

test("nothing is added to an invoice or a credit note after it was made", async () => {
  const { server, finance, first, second, invoice, linesOn, night } = await openWithDebts();
  const { db } = server;
  const { invoiceId } = await invoice(first);
  const { creditNoteId } = await finance.do("finance.creditInvoice", { invoiceId, ...await linesOn(first, ({ night: on }) => on === night(0)), reason: "Not used" });
  const other = db.prepare("SELECT id FROM folio_entries WHERE folio_id = ? AND kind = 'room'").pluck().get(second);
  assert.throws(() => db.prepare("INSERT INTO invoice_entries (invoice_id, entry_id, credit_note_id) VALUES (?, ?, ?)").run(invoiceId, other, creditNoteId), /only the lines/);
  assert.throws(() => db.prepare("INSERT INTO invoice_entries (invoice_id, entry_id) VALUES (?, ?)").run(invoiceId, other), /only the lines/);
  assert.throws(() => db.prepare("INSERT INTO invoice_entries (invoice_id, entry_id) VALUES (?, ?)").run(creditNoteId, other), /only the lines/);
  assert.throws(() => db.prepare("UPDATE invoice_entries SET credit_note_id = ? WHERE credit_note_id IS NULL").run(creditNoteId), /only the lines/);
});

test("a credit note takes lines off an invoice once, and they can then be voided or invoiced again", async () => {
  const { finance, accountId, first, second, invoice, billOf, documentOf, linesOn, voidOf, ask, approve, server, owner, due } = await openWithDebts();
  const { invoiceId, invoiceNumber } = await invoice(first);
  await invoice(second);
  const before = await documentOf(invoiceId);
  await owner.do("property.setTax", { kind: "vat", rateBp: 1000, from: (await owner.read("frontOffice/today")).body.workingDay });
  const one = await linesOn(first, ({ night }) => night === before.lines[0].night);
  const input = { invoiceId, ...one, reason: "Room was never used" };
  const refused = (change: object) => finance.refused("finance.creditInvoice", { ...input, ...change });
  assert.equal(await refused({ invoiceId: "nothing" }), "NO_SUCH_INVOICE");
  assert.equal(await refused({ totalKobo: NIGHT + 1 }), "PRICE_CHANGED");
  assert.equal(await refused({ ...await linesOn(second) }), "NO_SUCH_LINE", "a line of another invoice");
  const { creditNoteId, creditNoteNumber } = await finance.do("finance.creditInvoice", input);
  const note = await documentOf(creditNoteId);
  assert.deepEqual([creditNoteNumber, note.kind, note.invoiceNumber, note.invoiceDate, note.netKobo, note.vatKobo, note.totalKobo, note.reason],
    ["CN-00001", "credit note", invoiceNumber, before.businessDate, 3_500_000, 262_500, NIGHT, "Room was never used"], "with the tax of the day it was charged");
  assert.equal(await refused({}), "NO_SUCH_LINE", "once");
  assert.deepEqual(await documentOf(invoiceId), before, "the invoice stays as it was handed over");
  const now = async () => (await billOf(first)).invoices.map(({ number, totalKobo, creditedKobo, dueKobo }) => [number, totalKobo, creditedKobo, dueKobo]);
  assert.deepEqual(await now(), [["INV-00001", NIGHT * 3, NIGHT, NIGHT * 2]]);
  assert.deepEqual([await due(first), (await billOf(first)).toInvoiceKobo], [NIGHT * 3, NIGHT], "by itself it makes nobody owe less");

  await approve(await ask("finance.voidCharge", { ...await voidOf(first, ({ invoiceNumber }) => invoiceNumber === null) }, finance));
  assert.equal(await due(first), NIGHT * 2);
  // A wrong invoice is credited whole, and its lines go on a new one.
  await finance.do("finance.creditInvoice", { ...input, ...await linesOn(first) });
  await finance.do("finance.receiveOnAccount", { accountId, payments: [transfer(NIGHT)], bills: [{ folioId: first, paidKobo: NIGHT, dueKobo: NIGHT * 2 }] });
  const again = await invoice(first);
  assert.deepEqual([(await documentOf(again.invoiceId)).paidKobo, (await documentOf(again.invoiceId)).dueKobo], [NIGHT, NIGHT], "the money is free for the new one");
  assert.deepEqual([again.invoiceNumber, await now()], ["INV-00003", [["INV-00001", NIGHT * 3, NIGHT * 3, 0], ["INV-00003", NIGHT * 2, 0, NIGHT]]]);
  assert.deepEqual((await owner.read("finance/documents?kind=credit%20note")).body.items.map(({ number }: any) => number), ["CN-00002", "CN-00001"]);
  const { db } = server;
  assert.throws(() => db.prepare("UPDATE invoice_entries SET credit_note_id = NULL").run(), /only added to/);
  assert.throws(() => db.prepare("UPDATE invoice_entries SET credit_note_id = (SELECT id FROM documents WHERE number = 'CN-00002') WHERE credit_note_id = ?").run(creditNoteId), /only added to/);
  assert.throws(() => db.prepare("INSERT INTO documents SELECT 'x', kind, n + 3, 'CN-X', folio_id, account_id, credits_id, 0, content, business_date, created_at, created_by FROM documents WHERE id = ?").run(creditNoteId), /skipped/);
  assert.throws(() => db.prepare("INSERT INTO documents SELECT 'x', kind, n + 2, 'CN-X', folio_id, account_id, credits_id, 1, content, business_date, created_at, created_by FROM documents WHERE id = ?").run(creditNoteId), /at most its total/);
});

test("a credit note can't leave an invoice with more discounts than charges", async () => {
  const { finance, stay, charge, discount, invoice, linesOn, billOf } = await openWithDebts();
  const { folioId } = await stay();
  await charge(folioId, 1_000_000);
  await discount(folioId, 100_000);
  const { invoiceId } = await invoice(folioId);
  const credit = async (pick: Parameters<typeof linesOn>[1]) => ({ invoiceId, ...await linesOn(folioId, pick), reason: "Wrong guest" });
  assert.equal(await finance.refused("finance.creditInvoice", await credit(({ kind }) => kind === "charge")), "BELOW_ZERO");
  await finance.do("finance.creditInvoice", await credit(({ charge, kind }) => charge === "posted" && kind !== "room"));
  assert.equal((await billOf(folioId)).invoices[0]!.dueKobo, 0);
});

test("a write-off needs someone else's yes, covers at most what is owed, and can be taken back", async () => {
  const { finance, owner, first, second, invoice, ask, approve, voidOf, due, billOf, account, requests, linesOn, show } = await openWithDebts();
  await invoice(first);
  const input = { folioId: first, amountKobo: NIGHT * 2, reason: "Company closed" };
  const { body } = await finance.send("finance.writeOff", { ...input, amountKobo: NIGHT * 3 + 1 });
  assert.deepEqual([body.error.code, body.error.details], ["TOO_MUCH", { mostKobo: NIGHT * 3 }]);
  const asked = await ask("finance.writeOff", input, finance);
  assert.equal(await due(first), NIGHT * 3, "nothing happens until the yes");
  assert.equal(await finance.refused("approvals.approve", { approvalId: asked! }), "NOT_YOURS");
  const own = await ask("finance.writeOff", { ...input, folioId: second, amountKobo: 1 }, owner);
  assert.equal(await owner.refused("approvals.approve", { approvalId: own! }), "SAME_PERSON");
  assert.equal((await approve(asked)).status, "approved");
  assert.deepEqual([await due(first), (await billOf(first)).invoices[0]!.dueKobo, (await account()).owedKobo], [NIGHT, NIGHT, NIGHT * 2], "the invoice is settled by it");
  assert.equal((await billOf(first)).vatKobo, 262_500 * 3, "the tax stays as charged");

  // Two requests for the same debt: the second comes too late.
  const two = [await ask("finance.writeOff", { ...input, amountKobo: NIGHT }, finance), await ask("finance.giveDiscount", { folioId: second, amountKobo: 600_000, reason: "Agreed" })];
  await finance.do("finance.receiveOnAccount", { accountId: (await account()).id, payments: [transfer(1)], bills: [{ folioId: first, paidKobo: 1, dueKobo: NIGHT }] });
  assert.equal((await approve(two[0]!)).status, "too late");
  await approve(two[1]!);

  // What was written off can't turn into money for the company.
  const { lines, invoices: [issued] } = await billOf(first);
  const onInvoice = lines.filter(({ kind }) => kind === "room");
  await finance.do("finance.creditInvoice", { invoiceId: issued!.id, lineIds: onInvoice.map(({ id }) => id), totalKobo: NIGHT * 3, reason: "Dispute" });
  const nights = await voidOf(first, ({ kind }) => kind === "room");
  assert.equal(await finance.refused("finance.voidCharge", nights), "BELOW_ZERO");
  const guests = (await show((await billOf(first)).bookingId!)).bills[0].folioId;
  const writtenOff = ({ kind }: { kind: string }) => kind === "write-off";
  assert.equal(await finance.refused("finance.moveCharges", { folioId: first, toFolioId: guests, ...await linesOn(first, writtenOff) }), "NO_SUCH_LINE");
  await approve(await ask("finance.voidCharge", await voidOf(first, writtenOff), finance));
  assert.equal(await due(first), NIGHT * 3 - 1);
  assert.deepEqual((await requests(first)).map(({ kind, status }) => [kind, status]), [["void", "approved"], ["write-off", "too late"], ["write-off", "approved"]]);
});

test("a write-off and taking it back leave the desk's own limit as it was", async () => {
  const { finance, ask, approve, voidOf, charge, discount, stay, billOf } = await openWithDebts();
  const { folioId } = await stay();
  await charge(folioId, 3_000_000);
  await approve(await ask("finance.writeOff", { folioId, amountKobo: 1_000_000, reason: "Will not pay" }, finance));
  assert.equal((await billOf(folioId)).toInvoiceKobo, VAT(3_000_000), "an invoice says what was charged");
  await approve(await ask("finance.voidCharge", await voidOf(folioId, ({ kind }) => kind === "write-off"), finance));
  assert.notEqual(await discount(folioId, 500_001), null);
  assert.equal(await discount(folioId, 500_000), null);
});

test("the accountant's codes are kept apart, and only closed days are exported", async () => {
  const hotel = await openForStays();
  const { inHouse, finance, front, read, run, night, server } = hotel;
  await inHouse();
  const codes = () => read("finance.ledgerAccounts", {}).items as { account: string; code: string; version: number }[];
  assert.deepEqual(codes().map(({ account }) => account).toSorted(), [...LEDGER_ACCOUNTS].toSorted(), "every account of the journal has one");
  const set = { account: "bank", code: "1120-01", version: 1 };
  assert.equal(await front.refused("finance.setAccountCode", set), "NOT_ALLOWED");
  assert.equal(await finance.refused("finance.setAccountCode", { ...set, code: "1100" }), "CODE_TAKEN");
  assert.equal(await finance.refused("finance.setAccountCode", { ...set, code: "=1+1" }), "INVALID_INPUT");
  await finance.do("finance.setAccountCode", set);
  assert.equal(await finance.refused("finance.setAccountCode", set), "CHANGED");
  const period = { from: night(0), until: night(0) };
  assert.equal(await finance.refused("finance.exportJournal", period), "NOT_CLOSED");
  at(1, "00:30");
  run("finance.closeDay", { day: night(0) });
  assert.throws(() => run("finance.exportJournal", { from: night(0), until: night(1) }), { code: "NOT_CLOSED" });
  assert.throws(() => run("finance.exportJournal", { from: night(-9), until: night(-1) }), { code: "NOTHING_TO_EXPORT" });
  const byRole = (role: "FD" | "FIN") => atDesk(server.db, hotel.ownerId, role).run;
  assert.throws(() => byRole("FD")("finance.exportJournal", period), { code: "NOT_YOURS" });
  assert.throws(() => byRole("FD")("finance.setAccountCode", { ...set, version: 2 }), { code: "NOT_YOURS" });
  const { fileName, csv } = byRole("FIN")("finance.exportJournal", period);
  assert.equal(fileName, `journal-${night(0)}-to-${night(0)}.csv`);
  const day = night(0);
  assert.deepEqual(csv.split("\r\n"), [
    "Date,Reference,Account code,Account,Description,Debit,Credit",
    `${day},${day}-charges,1200,Guest ledger,Charges and what was taken off,37625.00,`,
    `${day},${day}-charges,4100,Rooms,Charges and what was taken off,,35000.00`,
    `${day},${day}-charges,2310,VAT,Charges and what was taken off,,2625.00`,
    `${day},${day}-payments,1100,Cash,Payments,37625.00,`,
    `${day},${day}-payments,1200,Guest ledger,Payments,,37625.00`,
    "",
  ]);
  const { items } = read("finance.journalExports", {});
  assert.deepEqual(items.map(({ from, until, lines }: any) => [from, until, lines]), [[day, day, 5]]);

  // An account without a code is never left out in silence.
  server.db.exec("PRAGMA foreign_keys = OFF; DELETE FROM gl_accounts WHERE account = 'cash'");
  const inBooks = read("finance.journal", period).items as { account: string; code: string | null }[];
  assert.deepEqual(inBooks.filter(({ code }) => code === null).map(({ account }) => account), ["cash"]);
  assert.throws(() => run("finance.exportJournal", period), { code: "NO_CODE" });
});

test("a month with deposits, a group, a company, a refund, a write-off and tax withheld: the books agree with the bills", async () => {
  const hotel = await openForStays();
  const { server, run, read, night, reserve, inHouse, checkIn, checkOut, toCompany, accountId, holdGroup, pickUp, showGroup, standard, own, billOf, hire, chargeFor } = hotel;
  const { db } = server;
  const { personId: managerId } = await hire("MGT");
  db.exec("UPDATE password_givers SET at = 0");
  const yes = (approvalId: string) => assert.equal(atDesk(db, managerId).run("approvals.approve", { approvalId }).status, "approved");
  const payOn = (folioId: string, amountKobo: number, method = "cash") =>
    run("finance.takePayment", { folioId, payments: [{ amountKobo, method, reference: method === "cash" ? "" : "REF" }], dueKobo: billOf(folioId).dueKobo });
  const invoice = (folioId: string) => run("finance.issueInvoice", { folioId, totalKobo: billOf(folioId).toInvoiceKobo }).invoiceId as string;
  const lines = (folioId: string, pick: (line: any) => boolean) => {
    const picked = billOf(folioId).lines.filter((line: any) => line.counts && pick(line));
    return { lineIds: picked.map(({ id }: any) => id), totalKobo: sum(picked.map(({ amountKobo, vatKobo }: any) => amountKobo + vatKobo)) };
  };

  const { bookingId: company } = await reserve({ nights: 5 });
  const { folioId: firstOrder } = run("finance.billCompany", await toCompany(company));
  const { bookingId: later } = await reserve({ arrival: night(10), nights: 2 });
  const { folioId: secondOrder } = run("finance.billCompany", await toCompany(later, { reference: "PO-78" }));
  const { bookingId: cancelled } = await reserve({ arrival: night(20), nights: 2, deposit: { amountKobo: NIGHT, method: "card", reference: "POS" } });
  const { groupId } = await holdGroup({ arrival: night(12), nights: 2, cutoff: night(5), rooms: [{ roomTypeId: standard, rooms: 1 }] });
  const { bookingId: guest } = await pickUp(groupId, 1, { arrival: night(12), nights: 2 });
  const groupBill = (await showGroup(groupId)).folioId;
  payOn(groupBill, NIGHT, "transfer");
  checkIn(company, { room: "110", payments: [] });
  const debtor = await inHouse({ room: "101", nights: 2 });
  let firstInvoice = "";

  const events: Record<number, () => void> = {
    2: () => {
      checkOut(debtor);
      run("finance.postLateCharge", chargeFor(own(debtor).id, 2_000_000));
    },
    3: () => {
      run("property.setTax", { kind: "vat", rateBp: 1000, from: night(10) });
      yes(run("finance.writeOff", { folioId: own(debtor).id, amountKobo: own(debtor).dueKobo, reason: "Gone without paying" }).approvalId);
    },
    5: () => { checkOut(company); },
    6: () => { firstInvoice = invoice(firstOrder); },
    7: () => {
      run("reservations.cancelBooking", { bookingId: cancelled, reason: "Ill", keptKobo: 0 });
      yes(run("finance.askRefund", { folioId: own(cancelled).id, amountKobo: NIGHT, reason: "Cancelled in time" }).approvalId);
    },
    8: () => { run("finance.markRefundPaid", { refundId: read("finance.refundsToPay", {}).items[0].id, method: "card", reference: "POS 2" }); },
    9: () => {
      // One night was never used: a credit note, then a void.
      const one = lines(firstOrder, (line) => line.night === night(4));
      run("finance.creditInvoice", { invoiceId: firstInvoice, ...one, reason: "Not used" });
      yes(run("finance.voidCharge", { folioId: firstOrder, ...one, reason: "Not used" }).approvalId);
    },
    10: () => { checkIn(later, { room: "111", payments: [] }); },
    12: () => {
      checkOut(later);
      checkIn(guest, { room: "112", payments: [], guest: { name: "Guest 1", phone: "0803 555 2233" } });
    },
    14: () => { checkOut(guest); payOn(groupBill, billOf(groupBill).dueKobo); },
    15: () => { invoice(secondOrder); },
    25: () => {
      // 2% of the first order before VAT is withheld. The company pays the rest of it, and a part of the second.
      const dueKobo = billOf(firstOrder).dueKobo;
      const withheldKobo = 3_500_000 * 4 * 0.02;
      run("finance.receiveOnAccount", {
        accountId, payments: [transfer(dueKobo - withheldKobo + 1_000_000)], certificate: { number: "WHT 7", amountKobo: withheldKobo },
        bills: [{ folioId: firstOrder, paidKobo: dueKobo - withheldKobo, withheldKobo, dueKobo }, { folioId: secondOrder, paidKobo: 1_000_000, dueKobo: billOf(secondOrder).dueKobo }],
      });
    },
  };
  for (let n = 0; n < 31; n++) {
    at(n, "13:00");
    events[n]?.();
    at(n + 1, "00:30");
    run("finance.closeDay", { day: night(n) });
  }

  const { items } = read("finance.journal", { from: night(0), until: night(30) }) as { items: (JournalLine & { day: string })[] };
  const debit = ({ debitKobo, creditKobo }: JournalLine) => debitKobo - creditKobo;
  const over = (account: string) => sum(items.filter((line) => line.account === account).map(debit));
  for (const [key, each] of Map.groupBy(items, ({ day, part }) => `${day} ${part}`)) assert.equal(sum(each.map(debit)), 0, key);
  const all = (db.prepare("SELECT id, account_id AS accountId FROM folios").all() as { id: string; accountId: string | null }[]).map(({ id }) => billOf(id));
  const owed = (isCompany: boolean) => sum(all.filter((bill) => (bill.accountId !== null) === isCompany).map(({ dueKobo }) => dueKobo));
  const second = Math.round(3_500_000 * 1.1) * 2;
  assert.equal(over("companies"), second - 1_000_000, "the new VAT counts from its day, and not before");
  assert.equal(over("companies"), owed(true));
  assert.equal(read("finance.accounts", {}).items.find(({ id }: any) => id === accountId).owedKobo, owed(true));
  assert.equal(over("guestLedger") + over("advanceDeposits"), owed(false));
  assert.equal(owed(false), 0);
  assert.equal(over("withholdingTax"), 280_000);
  assert.equal(over("writeOffs"), VAT(2_000_000));
  assert.equal(over("refundsToPay"), 0);
  const paidBy = (method: string) => db.prepare("SELECT coalesce(sum(amount_kobo), 0) FROM payments WHERE method = ?").pluck().get(method) as number;
  assert.deepEqual([over("cash"), over("card"), over("bank")], [paidBy("cash"), paidBy("card") - NIGHT, paidBy("transfer")]);
  const entries = (where: string) => db.prepare(`SELECT coalesce(sum(amount_kobo), 0) FROM folio_entries WHERE ${where}`).pluck().get() as number;
  assert.deepEqual([over("vat"), over("rooms")], [-entries("kind = 'vat'"), -entries("kind = 'room'")]);

  const statementOf = (from: number, until: number) => read("finance.statement", { accountId, from: night(from), until: night(until) }).statement;
  const { openingKobo, closingKobo, lines: shown, invoices } = statementOf(0, 30);
  assert.deepEqual([openingKobo, closingKobo, shown.at(-1).balanceKobo], [0, owed(true), owed(true)]);
  assert.deepEqual(shown.slice(-3).map(({ kind, amountKobo }: any) => [kind, amountKobo]), [["payment", 280_000 - NIGHT * 4], ["tax withheld", -280_000], ["payment", -1_000_000]]);
  assert.deepEqual(invoices.map(({ number, dueKobo }: any) => [number, dueKobo]), [["INV-00002", second - 1_000_000]]);
  assert.equal(statementOf(6, 30).openingKobo, NIGHT * 5);
  assert.equal(addNights(night(0), 31), read("finance.openDay", {}).day.day);
});
