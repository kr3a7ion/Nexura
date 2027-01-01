import assert from "node:assert/strict";
import { KEY_HEADER } from "@hms/contract/command";
import { test } from "vitest";
import { endStay } from "../src/kernel/roomNights.ts";
import { postExtras, postNights } from "../src/modules/finance/public.ts";
import { openForBills } from "./billHotel.ts";
import { VAT } from "./groupHotel.ts";
import { countRows } from "./testServer.ts";

test("the total told at booking is the final total, also with uneven prices and a tax that changes during the stay", async () => {
  const { owner, night, plan, standard, show, stay, ownBill, post } = await openForBills();
  await owner.do("property.setNightPrices", { ratePlanId: plan, squares: [0, 1, 2].map((n) => ({ roomTypeId: standard, night: night(n) })), priceKobo: 3_333_300 });
  await owner.do("property.setTax", { kind: "vat", rateBp: 1025, from: night(2) });
  const vatAt = (kobo: number, rate: number) => Math.floor(kobo * rate / 10_000 + 0.5);
  const told = 3_333_300 * 3 + vatAt(3_333_300, 750) * 2 + vatAt(3_333_300, 1025) + VAT(450_000 * 3) + VAT(350_000);
  const { bookingId } = await stay({ nights: 3, extras: ["Breakfast", "Fruit basket"], totalKobo: told });
  const totals = async () => {
    const { totalKobo, lines } = await ownBill(bookingId);
    return [(await show(bookingId)).totalKobo, totalKobo, lines.filter(({ charge }) => charge === "planned").length];
  };
  assert.deepEqual(await totals(), [told, told, 5]);
  post((context) => postExtras(context, bookingId));
  assert.deepEqual(await totals(), [told, told, 3]);
  for (const n of [0, 1, 2]) {
    // The last night is charged at check-out, which marks it first.
    post((context) => postNights(context, bookingId, n < 2 ? [night(n)] : endStay({ db: context.db, today: night(3) }, bookingId, night(3)).posted));
    assert.deepEqual(await totals(), [told, told, 2 - n]);
  }
  assert.throws(() => post((context) => postNights(context, bookingId, [night(1)])), /on the bill already/);
  post((context) => postExtras(context, bookingId));
  assert.deepEqual(await totals(), [told, told, 0], "asking twice adds nothing");
});

test("a charge has its own VAT line, and its price is told before it is posted", async () => {
  const { server, desk, stay, billOf, charge, chargeFor } = await openForBills();
  const { folioId } = await stay();
  const wrong = await desk.send("finance.postCharge", chargeFor(folioId, 333, { quantity: 7, totalKobo: 2331 }));
  assert.deepEqual([wrong.body.error.code, wrong.body.error.details], ["PRICE_CHANGED", { totalKobo: 2506 }], "175 VAT on 2,331, not 25 on each of 7");
  await charge(folioId, 333, { quantity: 7, totalKobo: 2506, description: "SECRET shirts", category: "Laundry" });
  const { lines, netKobo, vatKobo, totalKobo } = await billOf(folioId);
  const line = lines.find(({ kind }) => kind === "charge")!;
  assert.deepEqual([line.category, line.description, line.quantity, line.amountKobo, line.vatKobo, line.by], ["Laundry", "SECRET shirts", 7, 2331, 175, "Person rsv"]);
  assert.deepEqual([netKobo, vatKobo, totalKobo], [3_502_331, 262_675, VAT(3_500_000) + 2506]);
  assert.deepEqual(server.db.prepare("SELECT kind, amount_kobo FROM folio_entries ORDER BY rowid").raw().all(), [["charge", 2331], ["vat", 175]]);
  const kept = ["audit_log", "events", "outbox"].map((table) => JSON.stringify(server.db.prepare(`SELECT * FROM ${table}`).all())).join();
  assert.ok(!kept.includes("SECRET"));
  for (const input of [{ unitKobo: 0 }, { unitKobo: -5 }, { quantity: 0 }, { unitKobo: 1.5 }]) {
    assert.equal(await desk.refused("finance.postCharge", chargeFor(folioId, 1000, input)), "INVALID_INPUT");
  }
  assert.equal(await desk.refused("finance.postCharge", chargeFor("nobody", 1000)), "NO_SUCH_BILL");
});

test("pressing twice makes one payment and one receipt, and a second desk must look at the bill again", async () => {
  const { server, desk, owner, stay, billOf } = await openForBills();
  const { folioId } = await stay();
  const input = { folioId, payments: [{ amountKobo: 1_000_000, method: "cash" }, { amountKobo: 500_000, method: "card", reference: "POS 1" }], dueKobo: VAT(3_500_000) };
  const pressed = await Promise.all(Array.from({ length: 10 }, () => desk.send("finance.takePayment", input, { [KEY_HEADER]: "one-press-of-the-button" })));
  assert.deepEqual(new Set(pressed.map(({ status, body }) => `${status} ${body.receiptNumber} ${body.dueKobo}`)), new Set([`200 RCT-00001 ${VAT(3_500_000) - 1_500_000}`]));
  assert.deepEqual(["payments", "payment_allocations", "documents"].map((table) => countRows(server.db, table)), [2, 2, 1]);

  // Both desks saw the same amount to pay, and both took it.
  const rest = { folioId, payments: [{ amountKobo: VAT(3_500_000) - 1_500_000, method: "cash" }], dueKobo: VAT(3_500_000) - 1_500_000 };
  const answers = await Promise.all([desk, owner].map((each) => each.send("finance.takePayment", rest)));
  assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 409]);
  assert.deepEqual(answers.find(({ status }) => status === 409)!.body.error.code, "BILL_CHANGED");
  assert.equal((await billOf(folioId)).dueKobo, 0);
  // A guest may leave money for what is to come, when the desk means it.
  await desk.do("finance.takePayment", { folioId, payments: [{ amountKobo: 200_000, method: "cash" }], dueKobo: 0 });
  assert.equal((await billOf(folioId)).dueKobo, -200_000);
  assert.equal(await desk.refused("finance.takePayment", { folioId, payments: [{ amountKobo: 5, method: "transfer" }], dueKobo: -200_000 }), "INVALID_INPUT");
});

test("an entry, a payment and a receipt are never changed or deleted, whatever the code does", async () => {
  const { server, night, stay, postStay, pay, finance, billOf } = await openForBills();
  const { bookingId, folioId } = await stay({ deposit: { amountKobo: 100_000, method: "cash" } });
  postStay(bookingId, night(0), night(1));
  await finance.do("finance.issueInvoice", { folioId, totalKobo: (await billOf(folioId)).toInvoiceKobo });
  await pay((await stay()).folioId, 5);
  const { db } = server;
  db.prepare("INSERT INTO number_gaps SELECT 'invoice', 50, 60, 'Restored', 0, id FROM staff LIMIT 1").run();
  for (const table of ["folios", "folio_entries", "payments", "payment_allocations", "documents", "invoice_entries", "number_gaps", "audit_log"]) {
    const before = db.prepare(`SELECT * FROM ${table}`).all();
    assert.ok(before.length > 0, table);
    const column = Object.keys(before[0] as object).at(-1);
    assert.throws(() => db.prepare(`UPDATE ${table} SET ${column} = ${column}`).run(), /only added to/, table);
    assert.throws(() => db.prepare(`DELETE FROM ${table}`).run(), /only added to/, table);
    assert.throws(() => db.prepare(`INSERT OR REPLACE INTO ${table} SELECT * FROM ${table}`).run(), /only added to|skipped|given out once/, table);
    assert.deepEqual(db.prepare(`SELECT * FROM ${table}`).all(), before);
  }

  const copy = (changes: string) => db.prepare(`
    INSERT INTO folio_entries (id, folio_id, booking_id, kind, category, description, night, quantity, answers_id, amount_kobo, business_date, created_at, created_by)
    SELECT ${changes}, business_date, created_at, created_by FROM folio_entries WHERE kind = 'room'`).run();
  assert.throws(() => copy("'x', folio_id, booking_id, kind, '', '', night, 1, id, 1 - amount_kobo"), /same amount/);
  copy("'x', folio_id, booking_id, kind, '', '', night, 1, id, -amount_kobo");
  assert.throws(() => copy("'y', folio_id, booking_id, kind, '', '', night, 1, id, -amount_kobo"), /UNIQUE|same amount/, "answered once");

  const [payment] = db.prepare("SELECT id FROM payments").pluck().all() as [string];
  const give = (amount: number, to = folioId) => db.prepare("INSERT INTO payment_allocations SELECT 'g' || random(), id, ?, ?, 0, created_by, NULL, business_date FROM payments WHERE id = ?").run(to, amount, payment);
  assert.throws(() => give(1), /given out once/);
  assert.throws(() => give(-100_001), /given out once/, "a bill can't give away more than it got");
  assert.throws(() => db.prepare("INSERT INTO payments (id, amount_kobo, method, reference, business_date, created_at, created_by) SELECT 'z', 1, 'cash', '', business_date, 0, created_by FROM payments").run(), /needs a receipt/);
  const document = (n: number) => db.prepare("INSERT INTO documents SELECT 'd', kind, ?, 'RCT-X', folio_id, 1, '{}', '', 0, created_by FROM documents WHERE kind = 'receipt' AND n = 1").run(n);
  for (const n of [1, 2, 4]) assert.throws(() => document(n), /skipped or used twice/, `number ${n}`);
  document(3);
  const invoice = (n: number) => db.prepare("INSERT INTO documents SELECT 'i', 'invoice', ?, 'INV-X', folio_id, 1, '{}', '', 0, created_by FROM documents WHERE kind = 'invoice'").run(n);
  assert.throws(() => invoice(2), /skipped or used twice/);
  invoice(61); // After the numbers whose loss was written down.
});

test("a receipt says how the bill stood, and never changes later", async () => {
  const { owner, desk, night, roomIds, stay, billOf, documentOf, pay, charge, show } = await openForBills();
  await owner.do("settings.setHotelDetails", { version: 6, details: { address: "12 Marina Road, Lagos", tin: "12345678-0001", bankName: "First Bank", bankAccountNo: "0123456789" } });
  const { bookingId, folioId } = await stay({
    nights: 2, rooms: [{ roomId: roomIds["101"], from: night(0) }], deposit: { amountKobo: 2_000_000, method: "card", reference: "POS 88" },
    guest: { name: "Ngozi Eze", phone: "0803 123 4567", company: "Aso Ltd", companyAddress: "1 Hill Road", companyTin: "87654321-0001" },
  });
  const { receiptId } = (await billOf(folioId)).payments[0]!;
  const receipt = await documentOf(receiptId!);
  const { at, businessDate, hotel, ...rest } = receipt;
  assert.deepEqual([hotel.name, hotel.address, hotel.tin, hotel.bankAccountNo, businessDate], ["Palm View Lodge", "12 Marina Road, Lagos", "12345678-0001", "0123456789", night(0)]);
  assert.ok(Math.abs(Date.now() - at) < 60_000);
  assert.deepEqual(rest, {
    kind: "receipt", number: "RCT-00001", purpose: "deposit", by: "Person rsv", folioNumber: "FO-2801", reference: "",
    to: { name: "Aso Ltd", address: "1 Hill Road", tin: "87654321-0001" },
    stay: { bookingNumber: "BK-2801", guestName: "Ngozi Eze", arrival: night(0), departure: night(2), roomType: "Standard", rooms: ["101"] },
    amountKobo: 2_000_000, payments: [{ amountKobo: 2_000_000, method: "card", reference: "POS 88" }],
    vatKobo: 525_000, totalKobo: 7_525_000, paidKobo: 2_000_000, dueKobo: 5_525_000,
  });

  await owner.do("settings.setHotelDetails", { version: 7, details: { address: "Moved", tin: "11111111-0001" } });
  await owner.do("settings.setHotelName", { version: 8, name: "Another Name" });
  await owner.do("property.setTax", { kind: "vat", rateBp: 2000, from: night(0) });
  await charge(folioId, 100_000, { totalKobo: 120_000 });
  const { guestId } = await show(bookingId);
  await desk.do("guests.updateGuest", { guestId, version: 1, contact: { name: "New Name", phone: "0803 123 4567" }, care: {} });
  const second = await documentOf((await pay(folioId, 1_000_000)).receiptId);
  const last = await documentOf((await pay(folioId, (await billOf(folioId)).dueKobo)).receiptId);
  assert.deepEqual(await documentOf(receiptId!), receipt);
  assert.deepEqual([second.purpose, second.hotel.name, second.to.name, second.totalKobo, second.paidKobo], ["part payment", "Another Name", "New Name", 8_520_000, 3_000_000]);
  assert.deepEqual([last.purpose, last.dueKobo, last.number], ["paid in full", 0, "RCT-00003"]);
  assert.equal(await documentOf("nobody"), null);
});

test("an invoice has what was charged and not invoiced before, once, and stays as it was", async () => {
  const { server, desk, finance, night, stay, postStay, billOf, documentOf, charge, pay } = await openForBills();
  const { bookingId, folioId } = await stay({ nights: 3, extras: ["Fruit basket"], totalKobo: VAT(3_500_000) * 3 + VAT(350_000), deposit: { amountKobo: 5_000_000, method: "cash" } });
  const invoice = async (totalKobo?: number) => finance.send("finance.issueInvoice", { folioId, totalKobo: totalKobo ?? (await billOf(folioId)).toInvoiceKobo });
  assert.equal((await invoice(0)).body.error.code, "NOTHING_TO_INVOICE", "nights to come are not on it");
  postStay(bookingId, night(0), night(2));
  assert.equal((await invoice(1)).body.error.code, "BILL_CHANGED");
  const { invoiceId, invoiceNumber } = (await invoice()).body;
  const first = await documentOf(invoiceId);
  const totalKobo = VAT(3_500_000) * 2 + VAT(350_000);
  assert.deepEqual([invoiceNumber, first.totalKobo, first.netKobo + first.vatKobo, first.paidKobo, first.dueKobo], ["INV-00001", totalKobo, totalKobo, 5_000_000, totalKobo - 5_000_000]);
  assert.deepEqual(first.lines.map(({ description, night, quantity, amountKobo, vatKobo }: any) => [description, night, quantity, amountKobo + vatKobo]),
    [["Fruit basket", null, 1, VAT(350_000)], ["Standard room", night(0), 1, VAT(3_500_000)], ["Standard room", night(1), 1, VAT(3_500_000)]]);
  assert.equal((await invoice()).body.error.code, "NOTHING_TO_INVOICE");

  await charge(folioId, 10_001);
  await pay(folioId, totalKobo - 5_000_000 + 6_000);
  const next = await documentOf((await invoice()).body.invoiceId);
  assert.deepEqual([next.number, next.totalKobo, next.paidKobo, next.dueKobo], ["INV-00002", VAT(10_001), 6_000, VAT(10_001) - 6_000], "money pays the older invoice first");
  assert.deepEqual(await documentOf(invoiceId), first);
  const { lines, invoices } = await billOf(folioId);
  assert.deepEqual([lines.map((line) => line.invoiceNumber), invoices.map((each) => each.number)],
    [["INV-00001", "INV-00001", "INV-00001", "INV-00002", null], ["INV-00001", "INV-00002"]]);
  assert.throws(() => server.db.prepare("INSERT INTO invoice_entries SELECT entry_id, invoice_id FROM invoice_entries LIMIT 1").run(), /UNIQUE/);

  const list = async (query: string) => (await desk.read(`finance/documents?${query}`)).body;
  const page = await list("kind=invoice&limit=1");
  assert.deepEqual([page.items[0].number, page.items[0].to], ["INV-00002", "Ngozi Eze"]);
  assert.deepEqual((await list(`kind=invoice&limit=1&after=${page.next}`)).items.map(({ number }: any) => number), ["INV-00001"]);
  assert.equal((await list("kind=receipt")).items.length, 2);
});
