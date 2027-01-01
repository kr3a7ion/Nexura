// Discounts, voids, agreed rates and refunds.
import assert from "node:assert/strict";
import { DESK_LIMIT_KOBO } from "@hms/contract/finance/corrections";
import { KEY_HEADER } from "@hms/contract/command";
import { test } from "vitest";
import { openForCorrections } from "./correctionHotel.ts";
import { VAT } from "./groupHotel.ts";
import { countRows } from "./testServer.ts";

const NIGHT = VAT(3_500_000);
const isCharge = ({ kind }: { kind: string }) => kind === "charge";
const cash = (amountKobo: number) => ({ amountKobo, method: "cash" });

test("a discount takes off exactly what was typed, with its VAT, and never more than was charged", async () => {
  const { server, desk, night, stay, postStay, charge, billOf, discount, approve, finance, documentOf, voidOf, rate, moneyOf } = await openForCorrections();
  const { bookingId, folioId } = await stay({ nights: 2 });
  const refused = (amountKobo: number) => desk.refused("finance.giveDiscount", { folioId, amountKobo, reason: "Loyal guest" });
  assert.equal(await refused(1), "BELOW_ZERO", "for nights to come there is the rate");
  await charge(folioId, 100_000, { description: "Dinner" });
  assert.equal(await refused(VAT(100_000) + 1), "BELOW_ZERO");
  assert.equal(await discount(folioId, 33_333), null, "within the desk's limit");
  const vat = Math.round(33_333 * 7.5 / 107.5);
  const { lines, vatKobo, dueKobo } = await billOf(folioId);
  const line = lines.find(({ kind }) => kind === "discount")!;
  assert.deepEqual([line.amountKobo, line.vatKobo, line.description, line.reason, line.counts], [-(33_333 - vat), -vat, "Discount: Loyal guest", "Loyal guest", true]);
  assert.deepEqual([vatKobo, dueKobo], [262_500 * 2 + 7_500 - vat, NIGHT * 2 + VAT(100_000) - 33_333]);
  assert.equal(await refused(VAT(100_000) - 33_333 + 1), "BELOW_ZERO", "all discounts together");
  await discount(folioId, VAT(100_000) - 33_333);
  assert.equal(await desk.refused("finance.voidCharge", { ...await voidOf(folioId, isCharge), reason: "Wrong" }), "BELOW_ZERO", "not the charge without its discount");

  postStay(bookingId, night(0), night(1));
  await approve(await discount(folioId, 1_000_000));
  assert.equal(await desk.refused("reservations.changeRate", await rate(bookingId, 900_000)), "BELOW_ZERO");
  assert.equal((await moneyOf(folioId))[0], NIGHT * 2 - 1_000_000);
  const { invoiceId } = await finance.do("finance.issueInvoice", { folioId, totalKobo: NIGHT - 1_000_000 });
  assert.equal((await documentOf(invoiceId)).totalKobo, NIGHT - 1_000_000);
  assert.equal(await refused(1), "BELOW_ZERO", "what is on an invoice needs a credit note");
  for (const wrong of [{ amountKobo: 0 }, { amountKobo: -5 }, { amountKobo: 1.5 }, { reason: "  a " }]) {
    assert.equal(await desk.refused("finance.giveDiscount", { folioId, amountKobo: 5, reason: "Loyal guest", ...wrong }), "INVALID_INPUT");
  }
  const kept = ["audit_log", "events", "outbox"].map((table) => JSON.stringify(server.db.prepare(`SELECT * FROM ${table}`).all())).join();
  assert.ok(!kept.includes("Loyal guest"), "what someone typed stays out of the logs");
});

test("a void answers a line and its VAT, and leaves the line where it was", async () => {
  const { server, desk, stay, charge, billOf, voidOf, ask, moneyOf, pay } = await openForCorrections();
  const { folioId } = await stay();
  await charge(folioId, 33_333, { quantity: 3, totalKobo: VAT(99_999), description: "Beer" });
  await charge(folioId, 5_000);
  const input = await voidOf(folioId, ({ description }) => description === "Beer");
  assert.equal(await desk.refused("finance.voidCharge", { ...input, totalKobo: input.totalKobo - 1 }), "PRICE_CHANGED");
  assert.equal(await ask("finance.voidCharge", input), null);
  const beer = (await billOf(folioId)).lines.filter(({ description }) => description === "Beer");
  assert.deepEqual(beer.map(({ amountKobo, vatKobo, counts, reason }) => [amountKobo, vatKobo, counts, reason]),
    [[99_999, 7_500, false, null], [-99_999, -7_500, false, "Posted twice"]]);
  assert.equal((await moneyOf(folioId))[0], NIGHT + VAT(5_000));
  assert.equal(await desk.refused("finance.voidCharge", input), "NO_SUCH_LINE", "once");
  assert.equal(await desk.refused("finance.voidCharge", { ...input, lineIds: [beer[1]!.id] }), "NO_SUCH_LINE", "and it can't be undone by voiding the void");
  const night = (await billOf(folioId)).lines.find(({ charge }) => charge === "planned")!;
  assert.equal(await desk.refused("finance.voidCharge", { ...input, lineIds: [night.id] }), "NOT_CHARGED_YET");

  // Two desks at once.
  const again = await voidOf(folioId);
  const answers = await Promise.all([1, 2].map(() => desk.send("finance.voidCharge", again)));
  assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 409]);
  // A void of what was paid is money owed back.
  await charge(folioId, 100_000);
  await pay(folioId, NIGHT + VAT(100_000));
  await ask("finance.voidCharge", await voidOf(folioId));
  assert.deepEqual(await moneyOf(folioId), [NIGHT, NIGHT + VAT(100_000), -VAT(100_000)]);
  assert.equal(server.db.prepare("SELECT sum(amount_kobo) FROM folio_entries").pluck().get(), 0);
});

test("the desk's limit counts all discounts and voids of a stay, on every bill, so it can't be passed in small steps", async () => {
  const { desk, stay, charge, billOf, voidOf, ask, discount, approve, toCompany, linesOn } = await openForCorrections();
  const { bookingId, folioId } = await stay();
  await charge(folioId, 2_000_000);
  for (let n = 0; n < 4; n++) assert.equal(await discount(folioId, DESK_LIMIT_KOBO / 5), null);
  await charge(folioId, 93_023); // ₦1,000 with its VAT, which is what is left.
  const last = (line: any) => isCharge(line) && line.amountKobo === 93_023;
  assert.equal(await ask("finance.voidCharge", await voidOf(folioId, last)), null, "the last of it");
  assert.notEqual(await discount(folioId, 1), null);
  await charge(folioId, 10);
  assert.notEqual(await ask("finance.voidCharge", await voidOf(folioId, ({ amountKobo }) => amountKobo === 10)), null);
  // A company's bill for the same stay has the same limit.
  const { folioId: theirs } = await desk.do("finance.billCompany", await toCompany(bookingId, await linesOn(folioId, ({ charge: each }) => each === "posted")));
  assert.notEqual(await discount(theirs, 1), null);
  // Taking a discount back makes room for as much, and no more.
  const [first] = (await billOf(theirs)).lines.filter(({ kind, counts }) => kind === "discount" && counts);
  assert.equal(await ask("finance.voidCharge", await voidOf(theirs, ({ id }) => id === first!.id)), null);
  assert.equal(await discount(theirs, DESK_LIMIT_KOBO / 5), null);
  assert.notEqual(await discount(theirs, 1), null);

  const other = await stay();
  await charge(other.folioId, 2_000_000);
  const approvalId = await discount(other.folioId, DESK_LIMIT_KOBO + 1);
  assert.equal((await billOf(other.folioId)).totalKobo, NIGHT + VAT(2_000_000), "nothing happens until someone approves");
  await approve(approvalId);
  assert.notEqual(await discount(other.folioId, 1), null, "what a manager approved counts too");
});

test("a line can't move away from its discount, and the discount can go along", async () => {
  const { desk, stay, charge, discount, toCompany, linesOn, moneyOf } = await openForCorrections();
  const { bookingId, folioId } = await stay();
  await charge(folioId, 100_000);
  await discount(folioId, 50_000);
  const alone = await toCompany(bookingId, await linesOn(folioId, isCharge));
  assert.equal(await desk.refused("finance.billCompany", alone), "BELOW_ZERO");
  assert.equal(await desk.refused("finance.billCompany", await toCompany(bookingId, await linesOn(folioId, ({ kind }) => kind === "discount"))), "BELOW_ZERO");
  const { folioId: theirs } = await desk.do("finance.billCompany", await toCompany(bookingId, await linesOn(folioId, ({ charge: each }) => each === "posted")));
  assert.deepEqual([(await moneyOf(folioId))[0], (await moneyOf(theirs))[0]], [NIGHT, VAT(100_000) - 50_000]);
});

test("an agreed rate changes every night, also those charged already, only after a yes", async () => {
  const { server, desk, night, stay, postStay, show, rate, ask, approve, billOf, moneyOf, pay, finance } = await openForCorrections();
  const { bookingId, folioId } = await stay({ nights: 3 });
  postStay(bookingId, night(0), night(1));
  const input = await rate(bookingId, 3_000_001);
  assert.equal(input.totalKobo, VAT(3_000_001) * 3);
  assert.equal(await desk.refused("reservations.changeRate", { ...input, totalKobo: 1 }), "PRICE_CHANGED");
  assert.equal(await desk.refused("reservations.changeRate", await rate(bookingId, 3_500_000)), "SAME_RATE");
  assert.equal(await desk.refused("reservations.changeRate", { ...input, bookingId: "nobody" }), "NO_SUCH_BOOKING");
  const approvalId = await ask("reservations.changeRate", input);
  assert.equal((await show(bookingId)).totalKobo, NIGHT * 3, "the old price holds meanwhile");
  assert.deepEqual(await approve(approvalId), { status: "approved", note: "" });
  assert.equal((await show(bookingId)).totalKobo, input.totalKobo);
  const { lines } = await billOf(folioId);
  assert.deepEqual(lines.map(({ amountKobo, charge, counts }) => [amountKobo, charge, counts]),
    [[3_500_000, "posted", false], [-3_500_000, "posted", false], [3_000_001, "posted", true], [3_000_001, "planned", true], [3_000_001, "planned", true]]);
  postStay(bookingId, night(1), night(3));
  assert.equal((await moneyOf(folioId))[0], input.totalKobo, "what was told is the final total");
  assert.equal(countRows(server.db, "reductions"), 0);

  // The nights changed since it was asked, so the total that was told is no longer right.
  const other = await stay({ arrival: night(10), nights: 2 });
  const stale = await ask("reservations.changeRate", await rate(other.bookingId, 2_000_000));
  const { ratePlanId } = await show(other.bookingId);
  await desk.do("reservations.changeDates", { bookingId: other.bookingId, version: 1, arrival: night(10), nights: 3, ratePlanId, totalKobo: NIGHT * 3 });
  const answer = await approve(stale);
  assert.equal(answer.status, "too late");
  assert.match(answer.note, /now costs/);
  assert.equal((await show(other.bookingId)).totalKobo, NIGHT * 3);

  await pay(folioId, input.totalKobo);
  await finance.do("finance.issueInvoice", { folioId, totalKobo: input.totalKobo });
  assert.equal(await desk.refused("reservations.changeRate", await rate(bookingId, 1_000_000)), "ON_AN_INVOICE");
});

test("a lower rate does not lower a fee that is due already, and a higher one keeps to a company's limit", async () => {
  const { desk, night, stay, rate, ask, approve, toCompany, moneyOf, finance, accountId } = await openForCorrections(NIGHT);
  const late = await stay({ deposit: cash(3_000_000) });
  await approve(await ask("reservations.changeRate", await rate(late.bookingId, 100_000)));
  const quote = async (kind: string) => (await desk.read(`reservations/endQuote?bookingId=${late.bookingId}&kind=${kind}`)).body.quote;
  assert.deepEqual([(await quote("cancelled")).feeKobo, (await quote("no show")).feeKobo], [1_750_000, 3_500_000]);
  // Nor can the money for the fee go back first.
  const { body } = await desk.send("finance.askRefund", { folioId: late.folioId, amountKobo: 1, reason: "Paid too much" });
  assert.deepEqual([body.error.code, body.error.details], ["TOO_MUCH", { mostKobo: 0 }]);

  const early = await stay({ arrival: night(10) });
  const { folioId: theirs } = await desk.do("finance.billCompany", await toCompany(early.bookingId));
  assert.equal(await desk.refused("reservations.changeRate", await rate(early.bookingId, 3_500_001)), "OVER_CREDIT_LIMIT");
  const approvalId = await ask("reservations.changeRate", await rate(early.bookingId, 3_000_000));
  await finance.do("finance.changeAccount", { accountId, version: 1, name: "Zuma Ltd", contact: "Desk", termsDays: 30, creditLimitKobo: 1 });
  assert.equal((await approve(approvalId)).status, "approved", "a lower price adds no debt");
  assert.equal((await moneyOf(theirs))[0], VAT(3_000_000));
});

test("a refund takes only what was paid above the bill, goes back the way it was paid, and is handed over once", async () => {
  const { server, desk, finance, owner, stay, pay, refund, approve, billOf, moneyOf, hire, setInHouse, charge } = await openForCorrections();
  const { bookingId, folioId } = await stay();
  await desk.do("finance.takePayment", { folioId, dueKobo: NIGHT, payments: [{ amountKobo: NIGHT, method: "card", reference: "POS 1" }, cash(300_000)] });
  await desk.do("finance.takePayment", { folioId, dueKobo: -300_000, payments: [{ amountKobo: 200_000, method: "transfer", reference: "TRF 1" }, cash(50_000)] });
  const refused = async (amountKobo: number) => (await desk.send("finance.askRefund", { folioId, amountKobo, reason: "Paid too much" })).body.error;
  // One night starting today: a no-show would cost ₦35,000 of the ₦43,125 paid.
  assert.deepEqual((await refused(550_001)).details, { mostKobo: 550_000 });
  const first = await refund(folioId, 400_000);
  assert.equal((await moneyOf(folioId))[2], -550_000);
  assert.equal((await approve(first)).status, "approved");
  assert.deepEqual(await moneyOf(folioId), [NIGHT, NIGHT + 150_000, -150_000], "it leaves the bill at once, so nobody can spend it");
  assert.equal((await refused(150_001)).code, "TOO_MUCH");
  // What the guest adds now does not eat the money that was promised.
  await charge(folioId, 100_000);
  const { refunds } = await billOf(folioId);
  assert.deepEqual(refunds.map(({ number, method, amountKobo, paidAt }) => [number, method, amountKobo, paidAt]), [["RF-001", "cash", 200_000, null], ["RF-002", "transfer", 200_000, null]],
    "the latest money first: ₦500 cash, ₦2,000 by transfer, and the rest from the first cash");

  const [inCash, byTransfer] = refunds as [any, any];
  const { desk: front } = await hire("FD");
  const hand = { refundId: inCash.id, method: "cash" };
  assert.equal(await desk.refused("finance.markRefundPaid", hand), "NOT_YOURS");
  assert.equal(await front.refused("finance.markRefundPaid", hand), "NOT_YOURS", "the guest is not in house");
  setInHouse(bookingId);
  assert.equal(await front.refused("finance.markRefundPaid", { refundId: byTransfer.id, method: "cash" }), "OTHER_METHOD");
  assert.equal(await front.refused("finance.markRefundPaid", { refundId: byTransfer.id, method: "transfer" }), "INVALID_INPUT", "without a reference");
  assert.equal(await front.refused("finance.markRefundPaid", { ...hand, refundId: "nobody" }), "NO_SUCH_REFUND");
  const answers = await Promise.all([front, finance, owner].map((each) => each.send("finance.markRefundPaid", hand)));
  assert.deepEqual(answers.map(({ status, body }) => body.error?.code ?? status).sort(), [200, "ALREADY_PAID", "ALREADY_PAID"]);
  assert.deepEqual((await finance.read("finance/refundsToPay")).body.items.map(({ number, payerName }: any) => [number, payerName]), [["RF-002", "Ngozi Eze"]]);
  await finance.do("finance.markRefundPaid", { refundId: byTransfer.id, method: "transfer", reference: "OUT 9" });
  assert.deepEqual((await billOf(folioId)).refunds.map(({ paidBy, reference }) => [paidBy === null, reference]), [[false, ""], [false, "OUT 9"]]);

  const { db } = server;
  assert.throws(() => db.prepare("UPDATE refunds SET paid_reference = 'x'").run(), /paid once/);
  assert.throws(() => db.prepare("DELETE FROM refunds").run(), /only added to/);
  const [cashPayment] = db.prepare("SELECT payment_id FROM payment_allocations WHERE refund_id = ?").pluck().all(inCash.id) as string[];
  const add = (amount: number, refundId: string | null) => db.prepare("INSERT INTO payment_allocations SELECT 'x', id, ?, ?, 0, created_by, ?, business_date, NULL FROM payments WHERE id = ?").run(folioId, amount, refundId, cashPayment);
  assert.throws(() => add(1, null), /given out once/, "money given back can't pay a bill again");
  assert.throws(() => add(-10_000_000, inCash.id), /given out once/);
  await pay(folioId, 5);
});

test("money owed back after a cancellation, by a group and by a company can all go back, and no more", async () => {
  const { desk, finance, owner, night, stay, refund, approve, moneyOf, holdGroup, showGroup, payFor, pay, toCompany, voidOf, ask, show, charge, linesOn, billOf } = await openForCorrections();
  const { bookingId, folioId } = await stay({ arrival: night(10), deposit: cash(1_000_000) });
  await desk.do("reservations.cancelBooking", { bookingId, reason: "Ill", keptKobo: 0 });
  // Two desks ask for all of it, and two managers say yes.
  const asked = [await refund(folioId, 1_000_000), await refund(folioId, 1_000_000, finance)];
  assert.equal((await approve(asked[1]!)).status, "approved");
  assert.equal(await owner.refused("approvals.approve", { approvalId: asked[0] }), "ALREADY_DECIDED");
  assert.deepEqual(await moneyOf(folioId), [0, 0, 0]);
  assert.equal((await show(bookingId)).ending.owedBackKobo, 0);
  assert.equal(await desk.refused("finance.askRefund", { folioId, amountKobo: 1, reason: "Again" }), "TOO_MUCH");

  // A late one keeps a fee. A manager gives that up too, by taking the fee off.
  const late = await stay({ deposit: cash(1_000_000) });
  await desk.do("reservations.cancelBooking", { bookingId: late.bookingId, reason: "Ill", keptKobo: 1_000_000 });
  const fee = await ask("finance.voidCharge", { ...await voidOf(late.folioId), reason: "Funeral" });
  assert.notEqual(fee, null);
  await approve(fee);
  await approve(await refund(late.folioId, 1_000_000));
  assert.deepEqual(await moneyOf(late.folioId), [0, 0, 0]);
  const small = await stay({ deposit: cash(1_000) });
  await desk.do("reservations.cancelBooking", { bookingId: small.bookingId, reason: "Ill", keptKobo: 1_000 });
  assert.notEqual(await ask("finance.voidCharge", await voidOf(small.folioId)), null, "a fee always needs a yes, however small");

  const { groupId } = await holdGroup();
  const { folioId: theirs, version } = await showGroup(groupId);
  await payFor(groupId, cash(2_000_000));
  assert.equal((await desk.do("reservations.cancelGroup", { groupId, version, reason: "Venue changed" })).owedBackKobo, 2_000_000);
  await approve(await refund(theirs, 2_000_000));
  assert.deepEqual(await moneyOf(theirs), [0, 0, 0]);

  // Of a company's bill, the company gets its own money, and the guest theirs.
  const mixed = await stay({ deposit: cash(500_000) });
  await charge(mixed.folioId, 1_000_000);
  const { folioId: company } = await desk.do("finance.billCompany", await toCompany(mixed.bookingId));
  await pay(company, (await moneyOf(company))[2]!);
  await approve(await ask("finance.voidCharge", await voidOf(company)));
  assert.deepEqual([(await moneyOf(company))[2], (await moneyOf(mixed.folioId))[2]], [-VAT(1_000_000), 0], "the night still needs the guest's money");
  assert.equal(await desk.refused("finance.askRefund", { folioId: company, amountKobo: 5, reason: "Paid too much" }), "NOT_YOURS");
  await approve(await refund(company, VAT(1_000_000), finance));
  await desk.do("finance.moveCharges", { folioId: company, toFolioId: mixed.folioId, ...await linesOn(company) });
  assert.equal((await billOf(mixed.folioId)).paidKobo + (await billOf(company)).paidKobo, NIGHT);
});

test("a group or a company gets back only its own money, and a guest only theirs", async () => {
  const { server, desk, finance, night, holdGroup, showGroup, pickUp, payFor, pay, linesOn, toCompany, charge, discount, voidOf, ask, refund, approve, moneyOf, show, stay } = await openForCorrections();
  const refused = async (folioId: string, amountKobo: number) => {
    const { body } = await finance.send("finance.askRefund", { folioId, amountKobo, reason: "Paid too much" });
    return [body.error.code, body.error.details];
  };
  const { groupId } = await holdGroup({ arrival: night(10), cutoff: night(5) });
  const { folioId: theirs } = await showGroup(groupId);
  const { bookingId } = await pickUp(groupId, 1, { arrival: night(10), nights: 1 });
  const own = (await show(bookingId)).bills[0].folioId as string;
  // The group's payment is the older one, so the guest's cash would have gone first.
  await payFor(groupId, { amountKobo: 2_000_000, method: "transfer", reference: "TRF 1" });
  await charge(own, 7_000_000);
  await pay(own, VAT(7_000_000));
  await desk.do("finance.moveCharges", { folioId: own, toFolioId: theirs, ...await linesOn(own, isCharge) });
  await desk.do("reservations.cancelBooking", { bookingId, reason: "Ill", keptKobo: 0 });
  assert.deepEqual(await moneyOf(theirs), [VAT(7_000_000), 2_000_000 + VAT(7_000_000), -2_000_000]);
  const methods = () => server.db.prepare("SELECT folio_id, method, sum(amount_kobo) FROM refunds GROUP BY folio_id, method ORDER BY min(rowid)").raw().all();
  await approve(await refund(theirs, 2_000_000));
  assert.deepEqual(methods(), [[theirs, "transfer", 2_000_000]]);
  await approve(await ask("finance.voidCharge", await voidOf(theirs)));
  assert.equal((await show(bookingId)).ending.owedBackKobo, VAT(7_000_000), "the guest is owed all they paid");
  await approve(await refund(own, VAT(7_000_000)));
  assert.deepEqual(methods(), [[theirs, "transfer", 2_000_000], [own, "cash", VAT(7_000_000)]]);

  // A group's bill that was paid only with the guest's money, and then gets lower by a discount for everyone.
  const alone = await holdGroup({ arrival: night(10), cutoff: night(5), name: "Second" });
  const { folioId: seconds } = await showGroup(alone.groupId);
  const picked = await pickUp(alone.groupId, 1, { arrival: night(10), nights: 1 });
  const guests = (await show(picked.bookingId)).bills[0].folioId as string;
  await charge(guests, 7_000_000);
  await pay(guests, VAT(7_000_000));
  await desk.do("finance.moveCharges", { folioId: guests, toFolioId: seconds, ...await linesOn(guests, isCharge) });
  await approve(await discount(seconds, 5_000_000));
  assert.ok((await moneyOf(seconds))[2]! < 0);
  assert.deepEqual(await refused(seconds, 1), ["TOO_MUCH", { mostKobo: 0 }]);
  await desk.do("reservations.cancelBooking", { bookingId: picked.bookingId, reason: "Ill", keptKobo: 0 });
  const { version } = await showGroup(alone.groupId);
  assert.equal((await desk.do("reservations.cancelGroup", { groupId: alone.groupId, version, reason: "Venue changed" })).owedBackKobo, 0);

  const mixed = await stay({ arrival: night(10), deposit: cash(1_000_000) });
  const { folioId: company } = await desk.do("finance.billCompany", await toCompany(mixed.bookingId));
  assert.equal((await moneyOf(company))[1], 1_000_000);
  // A company never pays ahead, so there is only something to give back when its bill gets lower.
  await charge(company, 930_233);
  await pay(company, NIGHT);
  await approve(await ask("finance.voidCharge", await voidOf(company)));
  assert.equal((await moneyOf(company))[2], -1_000_000);
  await approve(await refund(company, 1_000_000, finance));
  assert.deepEqual(await refused(company, 1), ["TOO_MUCH", { mostKobo: 0 }]);
  // The guest's own bill has only what the guest paid, also when it was away and came back.
  await desk.do("finance.moveCharges", { folioId: company, toFolioId: mixed.folioId, ...await linesOn(company) });
  assert.deepEqual([(await moneyOf(mixed.folioId))[1], (await moneyOf(company))[1]], [1_000_000, NIGHT - 1_000_000]);
  await pay(mixed.folioId, NIGHT);
  assert.deepEqual(await refused(mixed.folioId, 1_000_001), ["TOO_MUCH", { mostKobo: 1_000_000 }]);
  await approve(await refund(mixed.folioId, 1_000_000));
});

test("a guest in a group gets the desk's limit once, on whichever bill the discount is", async () => {
  const { desk, night, holdGroup, showGroup, pickUp, linesOn, charge, discount, voidOf, ask, show } = await openForCorrections();
  const { groupId } = await holdGroup({ arrival: night(10), cutoff: night(5) });
  const { folioId: theirs } = await showGroup(groupId);
  const open = async (n: number) => {
    const { bookingId } = await pickUp(groupId, n, { arrival: night(10), nights: 1 });
    const own = (await show(bookingId)).bills[0].folioId as string;
    await charge(own, 3_000_000);
    return own;
  };
  const move = async (folioId: string, toFolioId: string, pick = isCharge) => desk.do("finance.moveCharges", { folioId, toFolioId, ...await linesOn(folioId, pick) });
  const first = await open(1);
  await charge(first, 1_000_000, { description: "Wine" });
  assert.equal(await discount(first, DESK_LIMIT_KOBO), null);
  await charge(theirs, 2_000_000, { description: "Hall" });
  await desk.do("finance.moveCharges", { folioId: first, toFolioId: theirs, ...await linesOn(first, (line) => isCharge(line) && line.amountKobo === 3_000_000) });
  assert.notEqual(await discount(theirs, 1), null, "first on their own bill, and then on the group's");
  await charge(theirs, 1_000, { description: "Water" });
  assert.equal(await ask("finance.voidCharge", await voidOf(theirs, (line) => isCharge(line) && line.amountKobo === 1_000)), null, "the group's own charges have their own limit for voids");

  const { groupId: secondId } = await holdGroup({ arrival: night(10), cutoff: night(5), name: "Second" });
  const { folioId: seconds } = await showGroup(secondId);
  const { bookingId } = await pickUp(secondId, 1, { arrival: night(10), nights: 1 });
  const own = (await show(bookingId)).bills[0].folioId as string;
  await charge(own, 3_000_000);
  await move(own, seconds);
  await charge(seconds, 2_000_000, { description: "Hall" });
  assert.equal(await discount(seconds, DESK_LIMIT_KOBO), null);
  await desk.do("finance.moveCharges", { folioId: seconds, toFolioId: own, ...await linesOn(seconds, (line) => isCharge(line) && line.amountKobo === 3_000_000) });
  assert.notEqual(await discount(own, 1), null, "and the other way round");
});

test("a small fee, or a small line on a closed bill, needs a yes too", async () => {
  const { owner, desk, night, plan, standard, stay, charge, voidOf, ask, holdGroup, pickUp, showGroup } = await openForCorrections();
  await owner.do("property.setNightPrices", { ratePlanId: plan, squares: [{ roomTypeId: standard, night: night(1) }], priceKobo: 100_000 });
  const { groupId } = await holdGroup({ arrival: night(1), cutoff: night(1), nights: 1 });
  const { folioId } = await showGroup(groupId);
  const { bookingId } = await pickUp(groupId, 1, { arrival: night(1), nights: 1 });
  await desk.do("reservations.cancelBooking", { bookingId, reason: "Ill", keptKobo: 0, billedKobo: 50_000 });
  assert.notEqual(await ask("finance.voidCharge", await voidOf(folioId)), null);
  await charge(folioId, 1_000);
  assert.equal(await ask("finance.voidCharge", await voidOf(folioId, isCharge)), null, "the group's bill is open");

  const ended = await stay({ arrival: night(10) });
  await charge(ended.folioId, 1_000);
  await desk.do("reservations.cancelBooking", { bookingId: ended.bookingId, reason: "Ill", keptKobo: 0 });
  assert.notEqual(await ask("finance.voidCharge", await voidOf(ended.folioId)), null);
});

test("when a company's bill gets lower the guest's own money returns, and a discount taken back keeps to its limit", async () => {
  const { desk, finance, accountId, night, stay, charge, toCompany, linesOn, voidOf, ask, approve, discount, rate, refund, moneyOf, billOf, hire, setInHouse, pay } = await openForCorrections();
  const { bookingId, folioId } = await stay({ arrival: night(10), deposit: cash(1_000_000) });
  await charge(folioId, 2_000_000);
  await charge(folioId, 100_000);
  const { folioId: rooms } = await desk.do("finance.billCompany", await toCompany(bookingId, { reference: "PO-1", ...await linesOn(folioId, ({ kind }) => kind === "room") }));
  const { folioId: rest } = await desk.do("finance.billCompany", await toCompany(bookingId, { reference: "PO-2", ...await linesOn(folioId) }));
  assert.deepEqual([(await moneyOf(rooms))[1], (await moneyOf(rest))[1]], [0, 1_000_000]);
  await approve(await discount(rest, 1_500_000));
  const left = VAT(2_000_000) + VAT(100_000) - 1_500_000;
  assert.deepEqual([(await moneyOf(rest))[1], (await moneyOf(folioId))[2]], [left, left - 1_000_000]);
  await approve(await ask("finance.voidCharge", await voidOf(rest)));
  assert.deepEqual([await moneyOf(rest), (await moneyOf(folioId))[2]], [[0, 0, 0], -1_000_000]);

  // A lower rate for nights that the company pays, of which the guest had paid a part.
  const other = await stay({ arrival: night(20), deposit: cash(3_000_000) });
  const { folioId: theirs } = await desk.do("finance.billCompany", await toCompany(other.bookingId));
  await approve(await ask("reservations.changeRate", await rate(other.bookingId, 1_000_000)));
  assert.deepEqual([await moneyOf(theirs), (await moneyOf(other.folioId))[2]], [[VAT(1_000_000), VAT(1_000_000), 0], VAT(1_000_000) - 3_000_000]);

  await charge(theirs, 1_000_000);
  await discount(theirs, 400_000);
  const { items: [account] } = (await finance.read("finance/accounts")).body;
  await finance.do("finance.changeAccount", { accountId, version: account.version, name: "Zuma Ltd", contact: "Desk", termsDays: 30, creditLimitKobo: account.owedKobo });
  assert.equal(await desk.refused("finance.voidCharge", await voidOf(theirs, ({ kind }) => kind === "discount")), "OVER_CREDIT_LIMIT");

  // Only Finance hands a company's money back, also while the guest is in house.
  await pay(theirs, (await moneyOf(theirs))[2]!);
  await discount(theirs, 7_000);
  await approve(await refund(theirs, 7_000, finance));
  setInHouse(other.bookingId);
  const { desk: front } = await hire("FD");
  assert.equal(await front.refused("finance.markRefundPaid", { refundId: (await billOf(theirs)).refunds[0]!.id, method: "cash" }), "NOT_YOURS");
});

test("pressing twice gives one discount, one request and one refund", async () => {
  const { server, desk, manager, stay, charge, pay } = await openForCorrections();
  const { folioId } = await stay();
  await charge(folioId, 2_000_000);
  await pay(folioId, NIGHT + VAT(2_000_000) + 700_000);
  const press = async (name: string, input: object, who = desk) => {
    const header = { [KEY_HEADER]: `press-${name.replace(".", "-")}` };
    const answers = await Promise.all(Array.from({ length: 5 }, () => who.send(name, input, header)));
    assert.equal(new Set(answers.map(({ body }) => JSON.stringify(body))).size, 1);
    return answers[0]!.body;
  };
  await press("finance.giveDiscount", { folioId, amountKobo: 5_000, reason: "Loyal guest" });
  const { approvalId } = await press("finance.askRefund", { folioId, amountKobo: 700_000, reason: "Paid too much" });
  await press("approvals.approve", { approvalId }, manager);
  assert.deepEqual(["reductions", "approvals", "refunds"].map((table) => countRows(server.db, table)), [1, 1, 1]);
});
