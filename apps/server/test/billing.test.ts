// Who pays: the guest, the group or a company.
import assert from "node:assert/strict";
import { accounts as accountsRead } from "@hms/contract/finance/accounts";
import { test } from "vitest";
import { openForBills } from "./billHotel.ts";
import { PRIVATE, VAT } from "./groupHotel.ts";

const NIGHT = VAT(3_500_000);
const isRoom = ({ kind }: { kind: string }) => kind === "room";

test("a company pays for the rooms, the guest for the rest, and what the guest paid goes along", async () => {
  const { server, desk, night, show, stay, postStay, billOf, documentOf, toCompany, linesOn, charge, pay } = await openForBills();
  const told = NIGHT * 3 + VAT(350_000);
  const { bookingId, folioId } = await stay({ nights: 3, extras: ["Fruit basket"], totalKobo: told, deposit: { amountKobo: 4_000_000, method: "cash" } });
  const first = await documentOf((await billOf(folioId)).payments[0]!.receiptId!);
  postStay(bookingId, night(0), night(1));
  await charge(folioId, 12_345);

  const lines = await linesOn(folioId, isRoom);
  assert.equal(await desk.refused("finance.billCompany", await toCompany(bookingId, { ...lines, totalKobo: lines.totalKobo + 1 })), "PRICE_CHANGED");
  const billed = await desk.do("finance.billCompany", await toCompany(bookingId, lines));
  // The guest still owes 372,095 of their own things, and paid 4,000,000.
  const own = VAT(350_000) + VAT(12_345);
  assert.deepEqual([billed.number, billed.totalKobo, billed.paidKobo], ["FO-2801-2", NIGHT * 3, 4_000_000 - own]);
  const [guest, company] = [await billOf(folioId), await billOf(billed.folioId)];
  assert.deepEqual([guest.totalKobo, guest.paidKobo, guest.dueKobo], [own, own, 0]);
  assert.deepEqual([company.payer, company.payerName, company.reference, company.totalKobo, company.dueKobo], ["company", "Zuma Ltd", "PO-77", NIGHT * 3, NIGHT * 3 + own - 4_000_000]);
  assert.deepEqual(company.payments.map(({ cameFrom, receiptNumber }) => [cameFrom, receiptNumber]), [["FO-2801", "RCT-00001"]]);
  const away = guest.lines.filter(({ counts }) => !counts);
  assert.deepEqual(away.map(({ amountKobo, vatKobo, movedTo }) => [amountKobo, vatKobo, movedTo]), [[3_500_000, 262_500, "FO-2801-2"], [-3_500_000, -262_500, null]]);

  // Nights that are posted later go straight to the company, and the stay costs what it did.
  const more = told + VAT(12_345);
  assert.equal((await show(bookingId)).totalKobo, more);
  postStay(bookingId, night(1), night(3));
  assert.deepEqual([(await billOf(billed.folioId)).totalKobo, (await billOf(folioId)).totalKobo, (await show(bookingId)).totalKobo], [NIGHT * 3, own, more]);
  assert.deepEqual((await show(bookingId)).bills.map(({ payer, dueKobo }: any) => [payer, dueKobo]), [["guest", 0], ["company", company.dueKobo]]);

  // Money is counted once, on the day it came in.
  assert.equal(server.db.prepare("SELECT sum(amount_kobo) FROM payments").pluck().get(), 4_000_000);
  assert.deepEqual(await documentOf((await billOf(billed.folioId)).payments[0]!.receiptId!), first);

  assert.equal(await desk.refused("finance.takePayment", { folioId: billed.folioId, payments: [{ amountKobo: 1, method: "cash" }], dueKobo: company.dueKobo }), "NOT_YOURS");
  const receipt = await documentOf((await pay(billed.folioId, company.dueKobo)).receiptId);
  assert.deepEqual([receipt.to.name, receipt.reference, receipt.purpose, receipt.dueKobo], ["Zuma Ltd", "PO-77", "paid in full", 0]);

  // Back again: the guest's own money returns to them, the company's stays.
  const back = await linesOn(billed.folioId);
  const returned = await desk.do("finance.moveCharges", { folioId: billed.folioId, toFolioId: folioId, ...back });
  assert.deepEqual([returned.totalKobo, returned.paidKobo], [NIGHT * 3, 4_000_000 - own]);
  assert.deepEqual([(await billOf(billed.folioId)).dueKobo, (await billOf(folioId)).dueKobo], [-company.dueKobo, company.dueKobo]);
});

test("each purchase order has a bill, and lines that come back bring only the guest's own money", async () => {
  const { desk, night, stay, postStay, billOf, documentOf, toCompany, linesOn, charge, pay, finance } = await openForBills();
  const { bookingId, folioId } = await stay({ nights: 2, deposit: { amountKobo: 1_000_000, method: "cash" } });
  postStay(bookingId, night(0), night(1));
  const nightLine = async (n: number) => linesOn(folioId, (line) => line.night === night(n));
  const first = await desk.do("finance.billCompany", await toCompany(bookingId, await nightLine(0)));
  const second = await desk.do("finance.billCompany", await toCompany(bookingId, { reference: "PO-78", ...await nightLine(1) }));
  assert.deepEqual([first.number, first.paidKobo, second.number, second.paidKobo], ["FO-2801-2", 0, "FO-2801-3", 1_000_000], "it pays first for what is left");
  assert.equal(await desk.refused("finance.moveCharges", { folioId, toFolioId: first.folioId, lineIds: [(await billOf(folioId)).lines[0]!.id], totalKobo: 0 }), "NO_SUCH_LINE", "moved already");

  const { purpose } = await documentOf((await pay(first.folioId, 1)).receiptId);
  assert.equal(purpose, "part payment");
  await pay(second.folioId, 500_000);
  await charge(second.folioId, 1_000_000);
  const back = await desk.do("finance.moveCharges", { folioId: second.folioId, toFolioId: folioId, ...await linesOn(second.folioId, isRoom) });
  assert.equal(back.paidKobo, 1_000_000);
  assert.deepEqual([(await billOf(folioId)).dueKobo, (await billOf(second.folioId)).dueKobo], [NIGHT - 1_000_000, VAT(1_000_000) - 500_000]);

  await charge(folioId, 10_000);
  await desk.do("finance.billCompany", await toCompany(bookingId, { reference: "PO-79", ...await linesOn(folioId, isRoom) }));
  const { invoiceId } = await finance.do("finance.issueInvoice", { folioId, totalKobo: VAT(10_000) });
  assert.deepEqual((await documentOf(invoiceId)).lines.map(({ description }: any) => description), ["Dinner"], "what was moved away is not on the invoice");
});

test("a move is refused when the line has gone, is invoiced or is not for that guest, and when all is paid", async () => {
  const { desk, finance, night, stay, postStay, billOf, toCompany, linesOn, charge, pay, holdGroup, showGroup } = await openForBills();
  const { bookingId, folioId } = await stay({ arrival: night(1) });
  const other = await stay({ arrival: night(2) });
  const all = await toCompany(bookingId);
  assert.equal(await desk.refused("finance.billCompany", { ...all, accountId: "nobody" }), "NO_SUCH_ACCOUNT");
  assert.equal(await desk.refused("finance.billCompany", { ...all, bookingId: "nobody" }), "NO_SUCH_BOOKING");
  assert.equal(await desk.refused("finance.billCompany", { ...all, reference: " " }), "INVALID_INPUT");
  assert.equal(await desk.refused("finance.billCompany", { ...all, lineIds: [...all.lineIds, ...all.lineIds] }), "INVALID_INPUT");
  const move = { folioId, toFolioId: other.folioId, ...await linesOn(folioId) };
  assert.equal(await desk.refused("finance.moveCharges", move), "NOT_THEIR_BILL");
  const { groupId } = await holdGroup();
  assert.equal(await desk.refused("finance.moveCharges", { ...move, toFolioId: (await showGroup(groupId)).folioId }), "NOT_THEIR_BILL");

  // Both desks saw the same lines.
  const answers = await Promise.all([desk, finance].map((each, i) => each.send("finance.billCompany", { ...all, reference: `PO-${i}` })));
  assert.deepEqual(answers.map(({ status, body }) => body.error?.code ?? status).sort(), [200, "NO_SUCH_LINE"]);

  postStay(other.bookingId, night(2), night(3));
  await charge(other.folioId, 1_000);
  await finance.do("finance.issueInvoice", { folioId: other.folioId, totalKobo: (await billOf(other.folioId)).toInvoiceKobo });
  assert.equal(await desk.refused("finance.billCompany", await toCompany(other.bookingId)), "ON_AN_INVOICE");

  const paid = await stay({ arrival: night(3) });
  await pay(paid.folioId, NIGHT);
  assert.equal(await desk.refused("finance.billCompany", await toCompany(paid.bookingId)), "NOTHING_TO_MOVE");
  assert.equal((await billOf(paid.folioId)).dueKobo, 0, "and nothing was moved");
  await desk.do("reservations.cancelBooking", { bookingId: paid.bookingId, reason: "Ill", keptKobo: 0 });
  assert.equal(await desk.refused("finance.billCompany", { ...all, bookingId: paid.bookingId }), "NOT_OPEN");
  assert.equal(await desk.refused("finance.moveCharges", { ...all, folioId: paid.folioId, toFolioId: paid.folioId }), "INVALID_INPUT");
  assert.equal(await desk.refused("finance.postCharge", { folioId: paid.folioId, category: "Bar", description: "Beer", unitKobo: 1000, totalKobo: 1075 }), "NOT_OPEN");
});

test("the credit limit counts the nights to come, and holds with two desks at once", async () => {
  const { desk, finance, night, plan, stay, toCompany, chargeFor, charge, pay, show, openAccount, billOf, linesOn } = await openForBills(NIGHT * 3);
  const accounts = async () => accountsRead.result.parse((await finance.read("finance/accounts")).body).items;
  const stays = [];
  for (let n = 0; n < 6; n++) stays.push(await stay({ arrival: night(n * 3), nights: 2 }));
  const orders = await Promise.all(stays.map(({ bookingId }) => toCompany(bookingId)));
  const answers = await Promise.all(orders.map((order, i) => (i % 2 ? desk : finance).send("finance.billCompany", order)));
  assert.deepEqual(answers.map(({ status, body }) => body.error?.code ?? status).sort(), [200, ...Array(5).fill("OVER_CREDIT_LIMIT")]);
  assert.deepEqual(answers.find(({ status }) => status !== 200)!.body.error.details, { leftKobo: NIGHT });
  assert.equal((await accounts())[0]!.owedKobo, NIGHT * 2);
  // What the guest has paid is not the company's to owe.
  const paid = await stay({ arrival: night(30), nights: 2, deposit: { amountKobo: 1_000, method: "cash" } });
  assert.deepEqual((await desk.send("finance.billCompany", await toCompany(paid.bookingId))).body.error.details, { leftKobo: NIGHT });

  const { folioId } = answers.find(({ status }) => status === 200)!.body;
  assert.equal(await desk.refused("finance.postCharge", chargeFor(folioId, 3_500_001)), "OVER_CREDIT_LIMIT");
  await charge(folioId, 3_500_000);
  assert.equal(await desk.refused("finance.postCharge", chargeFor(folioId, 10)), "OVER_CREDIT_LIMIT");
  await pay(folioId, NIGHT);
  const [account] = await accounts();
  assert.deepEqual([account!.owedKobo, account!.bills.map(({ dueKobo }) => dueKobo)], [NIGHT * 2, [NIGHT * 2]]);

  // An extra the company pays for costs more on a longer stay. The added nights are the guest's own.
  const small = await openAccount({ name: "Aso Ltd", creditLimitKobo: VAT(450_000) });
  const told = NIGHT + VAT(450_000);
  const { bookingId, folioId: own } = await stay({ arrival: night(20), extras: ["Breakfast"], totalKobo: told });
  const breakfast = await linesOn(own, ({ kind }) => kind === "extra");
  const { folioId: theirs } = await desk.do("finance.billCompany", await toCompany(bookingId, { accountId: small, ...breakfast }));
  const longer = { bookingId, version: 2, arrival: night(20), nights: 2, ratePlanId: plan, totalKobo: told * 2 };
  assert.equal(await desk.refused("reservations.changeDates", longer), "OVER_CREDIT_LIMIT");
  const { version: v } = (await accounts()).find(({ id }) => id === small)!;
  await finance.do("finance.changeAccount", { accountId: small, version: v, name: "Aso Ltd", contact: "Desk", termsDays: 30, creditLimitKobo: VAT(900_000) });
  await desk.do("reservations.changeDates", longer);
  assert.deepEqual([(await billOf(theirs)).totalKobo, (await billOf(own)).totalKobo, (await show(bookingId)).totalKobo], [VAT(900_000), NIGHT * 2, told * 2]);
  const { owedKobo, bills } = (await accounts()).find(({ id }) => id === small)!;
  assert.deepEqual([owedKobo, bills.map(({ folioId, dueKobo }) => [folioId, dueKobo])], [VAT(900_000), [[theirs, VAT(900_000)]]]);
});

test("only Finance opens an account, one for each company, and its contact stays out of the logs", async () => {
  const { server, owner, desk, finance, openAccount } = await openForBills();
  const details = { name: "Shell Nigeria", contact: "SECRET-CONTACT 0803 555 0101", creditLimitKobo: 200_000_000 };
  assert.equal(await desk.refused("finance.openAccount", details), "NOT_ALLOWED");
  const accountId = await openAccount(details);
  assert.equal(await finance.refused("finance.openAccount", { ...details, name: " shell  NIGERIA" }), "ALREADY_THERE");
  for (const wrong of [{ name: "" }, { contact: "" }, { creditLimitKobo: 0 }, { creditLimitKobo: 1.5 }, { tin: "x" }]) {
    assert.equal(await finance.refused("finance.openAccount", { ...details, name: "New", ...wrong }), "INVALID_INPUT");
  }
  const change = { ...details, accountId, version: 1, termsDays: 30, creditLimitKobo: 1 };
  assert.equal(await finance.refused("finance.changeAccount", { ...change, name: "ZUMA Ltd" }), "ALREADY_THERE");
  assert.deepEqual(await finance.do("finance.changeAccount", change), { version: 2 });
  assert.equal(await finance.refused("finance.changeAccount", change), "CHANGED");
  assert.equal(await finance.refused("finance.changeAccount", { ...change, name: "New", accountId: "nobody" }), "NO_SUCH_ACCOUNT");
  const { items } = (await finance.read("finance/accounts")).body;
  assert.deepEqual(items.map(({ number, name, owedKobo }: any) => [number, name, owedKobo]), [["CL-002", "Shell Nigeria", 0], ["CL-001", "Zuma Ltd", 0]]);
  const kept = ["audit_log", "events", "outbox"].map((table) => JSON.stringify(server.db.prepare(`SELECT * FROM ${table}`).all())).join();
  assert.ok(!kept.includes("SECRET"));

  // A manager may let the desk look at City Ledger. It still can't open an account.
  await owner.do("people.setRoleDepartment", { role: "RSV", department: "finance", isOpen: true });
  assert.equal(await desk.refused("finance.openAccount", { ...details, name: "New" }), "NOT_YOURS");
  assert.equal(await desk.refused("finance.changeAccount", { ...change, version: 2 }), "NOT_YOURS");
});

test("the group's bill has the rooms it holds, its own charges and its deposit; other nights are the guest's own", async () => {
  const { desk, night, plan, show, holdGroup, pickUp, showGroup, payFor, billOf, documentOf, charge, linesOn } = await openForBills();
  const { groupId } = await holdGroup();
  const { folioId } = await showGroup(groupId);
  const { receiptId } = await payFor(groupId, { amountKobo: 1_000_000, method: "cash" });
  assert.equal((await documentOf(receiptId)).purpose, "deposit");
  await charge(folioId, 15_000_000, { category: "Hall", description: "Hall for two days" });
  const { bookingId } = await pickUp(groupId, 1, { arrival: night(4), nights: 3, extras: ["Fruit basket"], totalKobo: NIGHT * 3 + VAT(350_000) });
  const own = (await show(bookingId)).bills[0].folioId;
  const bill = await billOf(folioId);
  assert.deepEqual([bill.payer, bill.payerName, bill.totalKobo, bill.dueKobo], ["group", PRIVATE.name, NIGHT * 2 + VAT(15_000_000), NIGHT * 2 + VAT(15_000_000) - 1_000_000]);
  assert.deepEqual(bill.lines.map(({ description, guestName, night }) => [description, guestName, night]),
    [["Hall for two days", null, null], ["Standard room", "Guest 1", night(5)], ["Standard room", "Guest 1", night(6)]]);
  const { totalKobo, dueKobo, depositDueKobo, bills } = await show(bookingId);
  assert.deepEqual([totalKobo, dueKobo, depositDueKobo], [NIGHT * 3 + VAT(350_000), NIGHT + VAT(350_000), NIGHT], "the night before the group is theirs");
  assert.deepEqual(bills.map(({ payer }: any) => payer), ["guest", "group"]);

  // The organizer agrees to that night too. A hall is nobody's stay, so it stays.
  await desk.do("finance.moveCharges", { folioId: own, toFolioId: folioId, ...await linesOn(own, isRoom) });
  assert.deepEqual([(await show(bookingId)).dueKobo, (await billOf(folioId)).totalKobo], [VAT(350_000), NIGHT * 3 + VAT(15_000_000)]);
  assert.equal(await desk.refused("finance.moveCharges", { folioId, toFolioId: own, ...await linesOn(folioId, ({ category }) => category === "Hall") }), "NOT_THEIR_BILL");

  // An added night that the group holds goes on its bill, and one that it does not hold on the guest's.
  const two = await pickUp(groupId, 2, { nights: 1 });
  await desk.do("reservations.changeDates", { bookingId: two.bookingId, version: 1, arrival: night(5), nights: 3, ratePlanId: plan, totalKobo: NIGHT * 3 });
  assert.equal((await show(two.bookingId)).dueKobo, NIGHT);
  assert.equal((await billOf(folioId)).totalKobo, NIGHT * 5 + VAT(15_000_000));
  // With a deposit above the guest's own part, somebody would have to give it back.
  const { status, body } = await desk.send("reservations.pickUpGroupRoom", {
    groupId, roomTypeId: (await show(bookingId)).roomTypeId, arrival: night(5), nights: 2, adults: 1, source: "Phone",
    guest: { name: "Guest 3", phone: PRIVATE.phone }, totalKobo: NIGHT * 2, deposit: { amountKobo: 1, method: "cash" },
  });
  assert.deepEqual([status, body.error.code], [422, "DEPOSIT_TOO_HIGH"]);
});

test("a group that pays for the rooms is charged when its guest cancels late or does not come, and nothing avoids it", async () => {
  const { desk, night, plan, show, holdGroup, pickUp, showGroup, billOf, linesOn, charge, payFor } = await openForBills();
  const { groupId } = await holdGroup({ arrival: night(1), cutoff: night(1), nights: 2 });
  const { folioId } = await showGroup(groupId);
  const stay = { arrival: night(1), nights: 2 };
  const quote = async (bookingId: string, kind = "cancelled") => {
    const { feeKobo, keptKobo, billedKobo, owedBackKobo } = (await desk.read(`reservations/endQuote?bookingId=${bookingId}&kind=${kind}`)).body.quote;
    return [feeKobo, keptKobo, billedKobo, owedBackKobo];
  };
  const HALF = 1_750_000;
  const cancel = (bookingId: string, keptKobo: number, billedKobo: number) => desk.do("reservations.cancelBooking", { bookingId, reason: "Not coming", keptKobo, billedKobo });

  const one = await pickUp(groupId, 1, { ...stay, extras: ["Fruit basket"], totalKobo: NIGHT * 2 + VAT(350_000), deposit: { amountKobo: 100_000, method: "cash" } });
  assert.deepEqual(await quote(one.bookingId), [HALF, 0, HALF, 100_000], "the guest's own money is for their own things");
  assert.equal(await desk.refused("reservations.cancelBooking", { bookingId: one.bookingId, reason: "Not coming", keptKobo: 0 }), "FEE_CHANGED", "the group must be told");
  assert.deepEqual(await cancel(one.bookingId, 0, HALF), { keptKobo: 0, billedKobo: HALF, owedBackKobo: 100_000 });
  let bill = await billOf(folioId);
  assert.deepEqual([bill.totalKobo, bill.lines.map(({ kind, guestName }) => [kind, guestName])], [HALF, [["cancellation fee", "Guest 1"]]]);
  const { ending, totalKobo } = await show(one.bookingId);
  assert.deepEqual([ending.billedKobo, ending.keptKobo, ending.owedBackKobo, totalKobo], [HALF, 0, 100_000, HALF]);

  // Moving the nights to the guest, who has paid nothing, and then cancelling.
  const two = await pickUp(groupId, 2, stay);
  const own = (await show(two.bookingId)).bills[0].folioId;
  await desk.do("finance.moveCharges", { folioId, toFolioId: own, ...await linesOn(folioId, ({ bookingId }) => bookingId === two.bookingId) });
  assert.deepEqual(await quote(two.bookingId), [HALF, 0, HALF, 0]);
  await cancel(two.bookingId, 0, HALF);

  // Moving to other days, when the guest pays for them.
  const three = await pickUp(groupId, 3, stay);
  await desk.do("reservations.changeDates", { bookingId: three.bookingId, version: 1, arrival: night(40), nights: 1, ratePlanId: plan, totalKobo: NIGHT });
  assert.equal((await show(three.bookingId)).dueKobo, NIGHT);
  assert.deepEqual(await quote(three.bookingId), [HALF, 0, HALF, 0]);
  await cancel(three.bookingId, 0, HALF);

  // A guest who was booked with a night of their own in front owes the fee, which is a share of that night.
  const four = await pickUp(groupId, 4, { arrival: night(0), nights: 3, totalKobo: NIGHT * 3 });
  assert.deepEqual(await quote(four.bookingId, "no show"), [3_500_000, 0, 0, 0]);
  const { groupId: tonight } = await holdGroup({ arrival: night(0), cutoff: night(0) });
  const five = await pickUp(tonight, 5, { arrival: night(0), nights: 2 });
  assert.deepEqual(await quote(five.bookingId, "no show"), [3_500_000, 0, 3_500_000, 0]);
  await desk.do("reservations.markNoShow", { bookingId: five.bookingId, reason: "Did not come", keptKobo: 0, billedKobo: 3_500_000 });
  assert.equal((await billOf((await showGroup(tonight)).folioId)).dueKobo, 3_500_000);
  await desk.do("reservations.markNoShow", { bookingId: four.bookingId, reason: "Did not come", keptKobo: 0 });
  await charge(folioId, 1_000_000, { category: "Hall", description: "Hall" });
  await payFor(groupId, { amountKobo: 3_000_000, method: "cash" });

  // The group's debt outlives it, and only that much can still be paid.
  const { version } = await showGroup(groupId);
  assert.equal((await desk.do("reservations.cancelGroup", { groupId, version, reason: "Venue changed" })).owedBackKobo, 0);
  bill = await billOf(folioId);
  const owed = HALF * 3 + VAT(1_000_000) - 3_000_000;
  assert.equal(bill.dueKobo, owed);
  const late = { folioId, payments: [{ amountKobo: owed + 1, method: "cash" }], dueKobo: owed };
  assert.equal(await desk.refused("finance.takePayment", late), "TOO_MUCH");
  await payFor(groupId, { amountKobo: owed, method: "cash" });
  assert.equal(await desk.refused("finance.takePayment", { ...late, dueKobo: 0 }), "NOT_OPEN");
});

test("a company that pays for the room is billed for a late cancellation, and a guest's spent money is not given back", async () => {
  const { owner, desk, night, stay, billOf, toCompany, linesOn, charge } = await openForBills();
  const { bookingId, folioId } = await stay({ arrival: night(10), deposit: { amountKobo: 1_000_000, method: "cash" } });
  const { folioId: theirs } = await desk.do("finance.billCompany", await toCompany(bookingId));
  assert.deepEqual([(await billOf(folioId)).paidKobo, (await billOf(theirs)).paidKobo], [0, 1_000_000]);
  await endFreeTime(owner);
  assert.deepEqual(await desk.do("reservations.cancelBooking", { bookingId, reason: "Not coming", keptKobo: 0, billedKobo: 1_750_000 }), { keptKobo: 0, billedKobo: 1_750_000, owedBackKobo: 1_000_000 });
  assert.equal((await billOf(theirs)).dueKobo, 1_750_000);
  assert.equal(await desk.refused("finance.moveCharges", { folioId: theirs, toFolioId: folioId, ...await linesOn(theirs) }), "NOT_OPEN");

  const other = await stay({ deposit: { amountKobo: 1_000_000, method: "cash" } });
  await charge(other.folioId, 400_000);
  const spent = VAT(400_000);
  assert.deepEqual(await desk.do("reservations.cancelBooking", { bookingId: other.bookingId, reason: "Not coming", keptKobo: 1_000_000 - spent }), { keptKobo: 1_000_000 - spent, billedKobo: 0, owedBackKobo: 0 });
  assert.equal((await billOf(other.folioId)).dueKobo, 0);
  assert.equal((await linesOn(other.folioId)).totalKobo, 1_000_000);
});

/** Longer notice is asked from now on, so a booking 10 nights ahead is late. */
const endFreeTime = async (owner: any) => {
  const { version, bookingPolicy } = (await owner.read("settings/hotel")).body;
  await owner.do("settings.setBookingPolicy", { version, policy: { ...bookingPolicy, freeHours: 720 } });
};

test("the guest's own money comes back from the bill of a group or company that no longer needs it", async () => {
  const { desk, night, stay, show, billOf, toCompany, linesOn, pay, payFor, charge, holdGroup, pickUp, showGroup, plan } = await openForBills();
  const quoteOf = async (bookingId: string) => (await desk.read(`reservations/endQuote?bookingId=${bookingId}&kind=cancelled`)).body.quote;
  const { groupId } = await holdGroup({ arrival: night(10), cutoff: night(9), roomsPaidBy: "guests" });
  const { folioId: groupBill } = await showGroup(groupId);
  await payFor(groupId, { amountKobo: 500_000, method: "cash" });
  const { bookingId } = await pickUp(groupId, 1, { arrival: night(10), nights: 2 });
  const own = (await show(bookingId)).bills[0].folioId;
  await pay(own, NIGHT * 2);
  await desk.do("finance.moveCharges", { folioId: own, toFolioId: groupBill, ...await linesOn(own) });
  assert.deepEqual([(await billOf(own)).paidKobo, (await billOf(groupBill)).paidKobo], [0, NIGHT * 2 + 500_000]);

  // Fewer nights cost less, on whichever bill they are.
  await desk.do("reservations.changeDates", { bookingId, version: (await show(bookingId)).version, arrival: night(10), nights: 1, ratePlanId: plan, totalKobo: NIGHT });
  assert.deepEqual([(await billOf(own)).dueKobo, (await billOf(groupBill)).paidKobo], [-NIGHT, NIGHT + 500_000]);
  assert.equal((await quoteOf(bookingId)).owedBackKobo, NIGHT * 2);
  assert.equal((await desk.do("reservations.cancelBooking", { bookingId, reason: "Ill", keptKobo: 0 })).owedBackKobo, NIGHT * 2);
  assert.deepEqual([(await billOf(own)).dueKobo, (await billOf(groupBill)).dueKobo], [-NIGHT * 2, -500_000], "what the group paid stays the group's");
  assert.equal((await show(bookingId)).ending.owedBackKobo, NIGHT * 2);

  // What was charged for the guest stays paid. The guest's money goes along from the company to the group too.
  const other = await stay({ arrival: night(10), deposit: { amountKobo: 1_000_000, method: "cash" } });
  await charge(other.folioId, 200_000);
  const { folioId: theirs } = await desk.do("finance.billCompany", await toCompany(other.bookingId));
  await pay(theirs, 5_000);
  assert.equal((await quoteOf(other.bookingId)).owedBackKobo, 1_000_000 - VAT(200_000));
  await desk.do("reservations.cancelBooking", { bookingId: other.bookingId, reason: "Ill", keptKobo: 0 });
  assert.deepEqual([(await billOf(other.folioId)).dueKobo, (await billOf(theirs)).dueKobo], [VAT(200_000) - 1_000_000, -5_000]);
});

test("once the free time is over the fee belongs to whoever paid for the first night then, whatever moves later", async () => {
  const { owner, desk, night, stay, show, billOf, toCompany, linesOn, holdGroup, pickUp, showGroup } = await openForBills();
  const { groupId } = await holdGroup({ arrival: night(10), cutoff: night(9) });
  const { folioId: groupBill } = await showGroup(groupId);
  const guests = await pickUp(groupId, 1, { arrival: night(10), nights: 2 });
  const deposit = { amountKobo: 3_000_000, method: "cash" };
  const paying = await stay({ arrival: night(10), nights: 2, deposit });
  const company = await stay({ arrival: night(10), nights: 2, deposit });
  const { folioId: theirs } = await desk.do("finance.billCompany", await toCompany(company.bookingId));
  await endFreeTime(owner);
  const HALF = 1_750_000;
  const cancel = (bookingId: string, keptKobo: number, billedKobo: number) =>
    desk.do("reservations.cancelBooking", { bookingId, reason: "Not coming", keptKobo, billedKobo });

  // From the group to the guest, and then one night to a company.
  const own = (await show(guests.bookingId)).bills[0].folioId;
  await desk.do("finance.moveCharges", { folioId: groupBill, toFolioId: own, ...await linesOn(groupBill) });
  const lineOf = async (folioId: string, n: number) => linesOn(folioId, (line) => line.night === night(n));
  const { folioId: third } = await desk.do("finance.billCompany", await toCompany(guests.bookingId, await lineOf(own, 10)));
  await cancel(guests.bookingId, 0, HALF);
  assert.deepEqual([(await billOf(groupBill)).totalKobo, (await billOf(third)).totalKobo], [HALF, 0]);

  // A guest who paid moves the first night to a company.
  const { folioId: fourth } = await desk.do("finance.billCompany", await toCompany(paying.bookingId, await lineOf(paying.folioId, 10)));
  await desk.do("finance.billCompany", await toCompany(paying.bookingId));
  assert.deepEqual(await cancel(paying.bookingId, HALF, 0), { keptKobo: HALF, billedKobo: 0, owedBackKobo: 3_000_000 - HALF });
  assert.deepEqual([(await billOf(fourth)).totalKobo, (await billOf(fourth)).paidKobo], [0, 0]);

  // A company that paid in time owes the fee, also after the nights went back to the guest.
  await desk.do("finance.moveCharges", { folioId: theirs, toFolioId: company.folioId, ...await linesOn(theirs) });
  assert.deepEqual(await cancel(company.bookingId, 0, HALF), { keptKobo: 0, billedKobo: HALF, owedBackKobo: 3_000_000 });
  assert.equal((await billOf(theirs)).dueKobo, HALF);
});

test("a company over its limit can move lines between its own orders, and not add to them", async () => {
  const { desk, finance, night, plan, accountId, stay, show, toCompany, linesOn } = await openForBills();
  const { bookingId, folioId } = await stay({ arrival: night(10), nights: 2 });
  const nightLine = async (from: string, n: number) => linesOn(from, (line) => line.night === night(n));
  const one = await desk.do("finance.billCompany", await toCompany(bookingId, { reference: "PO-1", ...await nightLine(folioId, 10) }));
  const two = await desk.do("finance.billCompany", await toCompany(bookingId, { reference: "PO-2", ...await nightLine(folioId, 11) }));
  await finance.do("finance.changeAccount", { accountId, version: 1, name: "Zuma Ltd", contact: "Desk", termsDays: 30, creditLimitKobo: 1 });
  await desk.do("finance.moveCharges", { folioId: one.folioId, toFolioId: two.folioId, ...await linesOn(one.folioId) });
  assert.equal((await linesOn(two.folioId)).totalKobo, NIGHT * 2);
  // Nor does it stop the guest from staying longer at their own cost.
  const { version } = await show(bookingId);
  await desk.do("reservations.changeDates", { bookingId, version, arrival: night(10), nights: 3, ratePlanId: plan, totalKobo: NIGHT * 3 });
  const other = await stay({ arrival: night(10) });
  assert.equal(await desk.refused("finance.billCompany", await toCompany(other.bookingId)), "OVER_CREDIT_LIMIT");
});

test("two profiles of one guest become one, and every bill keeps its lines and its money", async () => {
  const { desk, night, stay, show, billOf, documentOf, toCompany, linesOn, charge } = await openForBills();
  const person = (name: string, phone: string) => ({ arrival: night(10), guest: { name, phone }, deposit: { amountKobo: 1_000_000, method: "cash" } });
  const keep = await stay(person("Ngozi Eze", "0803 123 4567"));
  const drop = await stay(person("Ngozi N. Eze", "0803 765 4321"));
  await charge(drop.folioId, 50_000);
  const { folioId: theirs } = await desk.do("finance.billCompany", await toCompany(drop.bookingId, await linesOn(drop.folioId, isRoom)));
  const folios = [keep.folioId, drop.folioId, theirs];
  const money = async () => Promise.all(folios.map(async (id) => {
    const { payerName: _, lines, ...rest } = await billOf(id);
    return { ...rest, lines: lines.map(({ guestName: __, ...line }) => line) };
  }));
  const before = await money();
  const { receiptId } = before[2]!.payments[0]!;
  const receipt = await documentOf(receiptId!);

  const keepId = (await show(keep.bookingId)).guestId;
  await desk.do("guests.mergeGuests", { keepId, dropId: (await show(drop.bookingId)).guestId, reason: "Same person" });
  assert.deepEqual(await money(), before);
  assert.deepEqual([(await billOf(drop.folioId)).payerName, (await billOf(theirs)).lines[0]!.guestName, (await show(drop.bookingId)).guestId], ["Ngozi Eze", "Ngozi Eze", keepId]);
  assert.deepEqual(await documentOf(receiptId!), receipt, "an old receipt has the old name");
});
