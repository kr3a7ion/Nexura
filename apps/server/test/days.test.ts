// Closing the day.
import assert from "node:assert/strict";
import { KEY_HEADER } from "@hms/contract/command";
import type { JournalLine } from "@hms/contract/finance/days";
import { test } from "vitest";
import { atDesk } from "./desk.ts";
import { VAT } from "./groupHotel.ts";
import { at, openForStays } from "./stayHotel.ts";

const NIGHT = VAT(3_500_000);
const FEE = VAT(1_750_000);

async function openForClosing(creditLimitKobo?: number) {
  const hotel = await openForStays(creditLimitKobo);
  const { run, read, night } = hotel;
  const openDay = () => read("finance.openDay", {}).day;
  const close = (n: number) => run("finance.closeDay", { day: night(n) });
  const closedDays = () => read("finance.closedDays", {}).items as any[];
  /** A day's journal as { "charges rooms": -3_500_000 }: a debit is above zero. */
  const journal = (n: number): Record<string, number> => Object.fromEntries((closedDays().find(({ day }) => day === night(n)).journal as JournalLine[])
    .map(({ part, account, debitKobo, creditKobo }) => [`${part} ${account}`, debitKobo - creditKobo]));
  const noShow = (bookingId: string) => {
    const { keptKobo, billedKobo } = read("reservations.endQuote", { bookingId, kind: "no show" }).quote;
    return run("reservations.markNoShow", { bookingId, reason: "Never came", keptKobo, billedKobo });
  };
  return { ...hotel, openDay, close, closedDays, journal, noShow };
}

test("a week with arrivals, early leavers and two missed days ends with the right bills, and every journal agrees with them", async () => {
  const hotel = await openForClosing();
  const { inHouse, reserve, checkIn, checkOut, leaveEarly, own, see, close, closedDays, journal, noShow, night, openDay, run, chargeFor, toCompany, billOf, setCleaning, moveTo } = hotel;
  const week = await inHouse({ nights: 7 });
  const short = await inHouse({ nights: 2, room: "102" });
  const { bookingId: company } = await reserve({ nights: 3 });
  const { folioId: companyBill } = run("finance.billCompany", await toCompany(company));
  checkIn(company, { room: "110" });
  const { bookingId: late } = await reserve({ arrival: night(1), nights: 2 });
  const { bookingId: missing } = await reserve({ arrival: night(1) });
  assert.deepEqual(own(week).lines.map(({ charge }: any) => charge), Array(7).fill("planned"));
  assert.throws(() => close(0), { code: "TOO_EARLY" });

  at(1, "00:00");
  assert.deepEqual(openDay().toCharge, { nights: 3, amountKobo: 10_500_000, vatKobo: 787_500 });
  assert.deepEqual(close(0), { businessDate: night(1) });
  assert.deepEqual(journal(0), {
    "charges guestLedger": NIGHT * 2, "charges companies": NIGHT, "charges rooms": -10_500_000, "charges vat": -787_500,
    "payments cash": NIGHT * 9, "payments guestLedger": -NIGHT * 9,
  });
  // Days 1 and 2 are missed. Guests come, pay and leave all the same.
  at(1, "15:00");
  checkIn(late, { room: "111" });
  run("finance.postCharge", chargeFor(own(week).id, 200_000));
  at(2, "10:00");
  assert.deepEqual(checkOut(short), { owedBackKobo: 0, openLaundry: [] });
  at(3, "07:00");
  setCleaning("102", "clean");
  // At seven in the morning, with two days open, today's guests come and go.
  const { bookingId: today } = run("frontOffice.walkIn", hotel.walkingIn({ room: "102" }));
  leaveEarly(week);
  const owedBack = NIGHT * 4 - FEE - VAT(200_000);
  assert.deepEqual(checkOut(week), { owedBackKobo: owedBack, openLaundry: [] });
  assert.equal(see(week).totalKobo, NIGHT * 3 + FEE + VAT(200_000));
  checkOut(company);
  checkOut(late);

  assert.throws(() => close(2), { code: "ALREADY_CLOSED" }, "one by one, the oldest first");
  assert.throws(() => close(1), (err: any) => err.code === "BLOCKED" && err.details.blockers.length === 1
    && err.details.blockers[0].items[0].id === missing && /^25 June can't be closed yet\. 1 guest has not arrived/.test(err.message));
  noShow(missing);
  assert.deepEqual([openDay().daysBehind, close(1), openDay().daysBehind, close(2)], [1, { businessDate: night(2) }, 0, { businessDate: night(3) }]);
  assert.deepEqual(closedDays().map(({ day, isLate, rooms }) => [day, isLate, rooms.sold]), [[night(2), false, 3], [night(1), true, 4], [night(0), false, 3]]);
  // The early leaving fee and the dinner were charged while day 1 was open. The night of day 2 counts on day 2.
  assert.equal(journal(1)["charges rooms"], -3_500_000 * 4);
  assert.equal(journal(1)["charges other"], -1_750_000);
  assert.equal(journal(1)["charges restaurant"], -200_000);
  assert.equal(journal(2)["charges rooms"], -3_500_000 * 3);
  assert.equal(journal(1)["deposits advanceDeposits"], -NIGHT, "the walk-in paid while day 1 was open, for a night that is not in the books yet");

  at(4, "00:30");
  assert.deepEqual(close(3), { businessDate: night(4) });
  at(4, "05:00");
  assert.deepEqual(checkOut(today), { owedBackKobo: 0, openLaundry: [] });
  for (const n of [4, 5, 6]) {
    at(n + 1, "01:00");
    close(n);
  }
  const totals = [week, short, company, late, today].map((id) => see(id).totalKobo);
  assert.deepEqual(totals, [NIGHT * 3 + FEE + VAT(200_000), NIGHT * 2, NIGHT * 3, NIGHT * 2, NIGHT]);
  assert.deepEqual([week, short, late, today].map((id) => own(id).dueKobo), [-owedBack, 0, 0, 0]);
  assert.equal(billOf(companyBill).dueKobo, NIGHT * 3);
  // Over the week: all that was charged, all that was paid, and the difference is what is owed.
  const over = (account: string) => closedDays().flatMap(({ journal }) => journal).filter((line: JournalLine) => line.account === account)
    .reduce((sum: number, { debitKobo, creditKobo }: JournalLine) => sum + debitKobo - creditKobo, 0);
  const paid = hotel.server.db.prepare("SELECT sum(amount_kobo) FROM payments").pluck().get();
  assert.equal(over("cash"), paid);
  assert.equal(over("rooms"), -3_500_000 * 11);
  assert.equal(over("companies"), NIGHT * 3);
  assert.equal(over("guestLedger") + over("advanceDeposits"), totals.reduce((a, b) => a + b, 0) - NIGHT * 3 - (paid as number));
});

test("an overdue guest, a missing one and a waiting request hold the day up, and each is named", async () => {
  const { inHouse, reserve, run, close, noShow, extend, payAll, own, see, openDay, journal, hire, server, night } = await openForClosing();
  const overdue = await inHouse();
  const { bookingId: missing, number } = await reserve();
  const { bookingId: tomorrow } = await reserve({ arrival: night(1) });
  const { personId: managerId } = await hire("MGT");
  server.db.exec("UPDATE password_givers SET at = 0");
  const discount = (amountKobo: number) => run("finance.giveDiscount", { folioId: own(overdue).id, amountKobo, reason: "Loyal guest" }).approvalId as string;
  at(1, "00:10");
  assert.throws(() => close(0), (err: any) => err.code === "BLOCKED" && err.message
    === `24 June can't be closed yet. 1 guest has not arrived. Check them in, or mark a no-show (${number}, Ngozi Eze).`, "who leaves today does not hold up yesterday");
  noShow(missing);
  close(0);

  at(2, "00:10");
  const asked = discount(1_000_000);
  const kinds = () => openDay().blockers.map(({ kind, items }: any) => [kind, items.map(({ id }: any) => id)]);
  assert.deepEqual(kinds(), [["arrivals", [tomorrow]], ["departures", [overdue]]], "what was asked after midnight is for the next day");
  noShow(tomorrow);
  assert.throws(() => close(1), { code: "BLOCKED", message: "25 June can't be closed yet. 1 guest should have left. Check them out, or extend the stay (room 101, Ngozi Eze)." });
  extend(overdue, 2);
  payAll(overdue);
  close(1);
  at(3, "09:00");
  assert.deepEqual(kinds(), [["approvals", [asked]]]);
  atDesk(server.db, managerId).run("approvals.decline", { approvalId: asked, note: "Not now" });
  close(2);
  assert.deepEqual([see(overdue).totalKobo, see(overdue).nightList.length], [NIGHT * 3, 3]);
  assert.deepEqual([0, 1, 2].map((n) => journal(n)["charges rooms"]), [-3_500_000, -3_500_000, -3_500_000], "each night once, on its own day");
});

test("each night is charged once to whoever pays, and a guest who leaves while days are open owes nothing twice", async () => {
  const { reserve, run, toCompany, holdGroup, pickUp, showGroup, standard, night, checkIn, checkOut, close, billOf, own, journal, see, server } = await openForClosing(VAT(3_500_000) * 3);
  const { bookingId: company } = await reserve({ nights: 3 });
  const { folioId } = run("finance.billCompany", await toCompany(company));
  const { groupId } = await holdGroup({ arrival: night(0), nights: 3, cutoff: night(0), rooms: [{ roomTypeId: standard, rooms: 1 }] });
  const { bookingId: guest } = await pickUp(groupId, 1, { arrival: night(0), nights: 3 });
  const groupBill = (await showGroup(groupId)).folioId;
  run("finance.takePayment", { folioId: groupBill, payments: [{ amountKobo: NIGHT, method: "transfer", reference: "T-1" }], dueKobo: billOf(groupBill).dueKobo });
  checkIn(company, { room: "101", payments: [] });
  checkIn(guest, { room: "102", payments: [], guest: { name: "Guest 1", phone: "0803 555 2233" } });
  const charged = (id: string) => billOf(id).lines.filter(({ charge }: any) => charge === "posted").map((line: any) => line.night);
  at(1, "08:00");
  close(0);
  assert.deepEqual([charged(folioId), charged(groupBill)], [[night(0)], [night(0)]]);
  assert.deepEqual([journal(0)["payments bank"], journal(0)["deposits advanceDeposits"]], [NIGHT, undefined], "the group's stay has begun");
  at(3, "08:00");
  checkOut(company);
  checkOut(guest);
  close(1);
  close(2);
  for (const id of [folioId, groupBill]) assert.deepEqual([charged(id), billOf(id).totalKobo], [[night(0), night(1), night(2)], NIGHT * 3]);
  assert.deepEqual([1, 2].map((n) => [journal(n)["charges companies"], journal(n)["charges guestLedger"]]), [[NIGHT, NIGHT], [NIGHT, NIGHT]]);
  assert.deepEqual([own(company).totalKobo, own(guest).totalKobo, see(guest).status], [0, 0, "departed"]);
  assert.equal(server.db.prepare("SELECT count(*) FROM room_nights WHERE charge = 'planned'").pluck().get(), 0);
});

test("deposits and refunds are in the journal until the stay begins and the money is handed over", async () => {
  const { reserve, run, own, night, close, journal, checkIn, payAll, hire, server, read, noShow } = await openForClosing();
  const { personId: managerId } = await hire("MGT");
  server.db.exec("UPDATE password_givers SET at = 0");
  const manager = atDesk(server.db, managerId);
  const { bookingId } = await reserve({ arrival: night(1), nights: 1 });
  const { bookingId: other } = await reserve({ arrival: night(1), nights: 1 });
  const pay = (id: string, amountKobo: number, method: string, reference = "") =>
    run("finance.takePayment", { folioId: own(id).id, payments: [{ amountKobo, method, reference }], dueKobo: own(id).dueKobo });
  pay(bookingId, 1_000_000, "card", "POS 1");
  pay(other, NIGHT + 700_000, "cash");
  at(1, "00:30");
  close(0);
  assert.deepEqual(journal(0), {
    "payments card": 1_000_000, "payments cash": NIGHT + 700_000, "payments guestLedger": -NIGHT - 1_700_000,
    "deposits advanceDeposits": -NIGHT - 1_700_000, "deposits guestLedger": NIGHT + 1_700_000,
  });
  at(1, "15:00");
  checkIn(bookingId);
  const { approvalId } = run("finance.askRefund", { folioId: own(other).id, amountKobo: 700_000, reason: "Paid too much" });
  manager.run("approvals.approve", { approvalId });
  at(2, "00:30");
  noShow(other);
  close(1);
  const feeVat = Math.round((3_500_000 * 750) / 10_750);
  assert.deepEqual(journal(1), {
    "charges guestLedger": NIGHT + 3_500_000, "charges rooms": -3_500_000, "charges cancellations": feeVat - 3_500_000, "charges vat": -262_500 - feeVat,
    "payments cash": NIGHT - 1_000_000, "payments guestLedger": 1_000_000 - NIGHT,
    "refunds guestLedger": 700_000, "refunds refundsToPay": -700_000,
    "deposits advanceDeposits": NIGHT + 1_700_000, "deposits guestLedger": -NIGHT - 1_700_000,
  });
  const [{ id: refundId }] = read("finance.refundsToPay", {}).items;
  run("finance.markRefundPaid", { refundId, method: "cash" });
  run("frontOffice.checkOut", { bookingId });
  at(3, "00:30");
  close(2);
  assert.deepEqual(journal(2), { "refunds refundsToPay": 700_000, "refunds cash": -700_000 });
});

test("a closed day can't be changed: what is put right later counts on the open day, and the database refuses anything else", async () => {
  const { inHouse, run, own, close, journal, night, openDay, server } = await openForClosing();
  const { db } = server;
  const bookingId = await inHouse({ nights: 2 });
  at(1, "00:30");
  close(0);
  const before = journal(0);
  run("finance.giveDiscount", { folioId: own(bookingId).id, amountKobo: 300_000, reason: "No water all night" });
  assert.deepEqual(openDay().journal.filter(({ account }: JournalLine) => account !== "vat").map(({ account, debitKobo, creditKobo }: JournalLine) => [account, debitKobo - creditKobo]),
    [["guestLedger", -300_000], ["discounts", 300_000 - Math.round((300_000 * 750) / 10_750)]]);
  assert.deepEqual(journal(0), before);
  const day = night(0);
  for (const [sql, why] of [
    [`INSERT INTO payments SELECT 'x', 1, 'cash', '', '${day}', 0, created_by, receipt_id, NULL FROM payments LIMIT 1`, /that day is closed/],
    [`INSERT INTO payment_allocations SELECT 'x', payment_id, folio_id, -1, 0, created_by, NULL, '${day}', NULL FROM payment_allocations LIMIT 1`, /that day is closed/],
    ["INSERT INTO payment_allocations SELECT 'x', payment_id, folio_id, -1, 0, created_by, NULL, NULL, NULL FROM payment_allocations LIMIT 1", /that day is closed/],
    [`INSERT INTO refunds (id, number, approval_id, folio_id, amount_kobo, method, created_at, paid_at, paid_by, paid_method, business_date)
      SELECT 'x', 'R-X', 'none', folio_id, 1, 'cash', 0, 0, created_by, 'cash', '${day}' FROM folio_entries LIMIT 1`, /that day is closed/],
    [`INSERT INTO journal_lines VALUES ('${day}', 'refunds', 'cash', 1, 0)`, /that day is closed/],
    ["UPDATE journal_lines SET debit_kobo = debit_kobo + 1", /only added to/],
    ["DELETE FROM journal_lines", /only added to/],
    ["DELETE FROM business_days", /only added to/],
    ["UPDATE business_days SET rooms_sold = 0", /only added to/],
    [`UPDATE hotel SET business_date = '${day}'`, /only closing a day/],
    [`UPDATE hotel SET business_date = '${night(2)}'`, /only closing a day/],
    [`INSERT INTO business_days SELECT '${day}', 0, closed_by, 0, 0, 0, 0 FROM business_days`, /only the open day/],
    [`INSERT INTO folio_entries (id, folio_id, kind, category, description, quantity, amount_kobo, business_date, created_at, created_by)
      SELECT 'x', folio_id, 'charge', '', '', 1, 1, '${day}', 0, created_by FROM folio_entries LIMIT 1`, /that day is closed/],
  ] as const) assert.throws(() => db.prepare(sql).run(), why, sql);
  db.exec("BEGIN");
  db.prepare("INSERT INTO journal_lines VALUES (?, 'payments', 'cash', 5, 0)").run(night(1));
  assert.throws(() => db.prepare("INSERT INTO business_days SELECT ?, 0, closed_by, 0, 0, 0, 0 FROM business_days").run(night(1)), /must balance/);
  db.exec("ROLLBACK");
});

test("after someone confirmed the clock, a manager closes the next day", async () => {
  const { close, night, openDay, server, ownerId } = await openForClosing();
  at(2, "00:05");
  server.db.exec("UPDATE server_clock SET is_confirmed = 1");
  const closing = atDesk(server.db, ownerId, "FIN");
  assert.throws(() => closing.run("finance.closeDay", { day: night(0) }), { code: "NOT_YOURS" });
  assert.equal(openDay().waitsForManager, true);
  close(0);
  assert.equal(openDay().waitsForManager, false);
  closing.run("finance.closeDay", { day: night(1) });
});

test("a room whose repair runs over is not on sale when the next day opens", async () => {
  const { run, roomIds, night, close, freeOf, standard, server } = await openForClosing();
  run("property.closeRoom", { roomId: roomIds["101"], from: night(0), until: night(0), reason: "No water" });
  server.db.exec("DELETE FROM jobs");
  assert.deepEqual(freeOf(standard, 1, 1), [12]);
  at(1, "00:05");
  close(0);
  assert.deepEqual(freeOf(standard, 1, 2), [11, 11]);
});

test("pressing twice closes one day, every screen hears of it, and only who may close days can", async () => {
  const { finance, front, server, night, owner } = await openForClosing();
  const stream = await finance.listen();
  assert.equal((await stream.next())?.event, "reload");
  at(1, "00:05");
  const key = { [KEY_HEADER]: "close-the-day" };
  const press = () => finance.send("finance.closeDay", { day: night(0) }, key);
  const answers = await Promise.all([press(), press(), press()]);
  assert.deepEqual(answers.map(({ status, body }) => [status, body.businessDate]), Array(3).fill([200, night(1)]));
  assert.equal(await owner.refused("finance.closeDay", { day: night(0) }), "ALREADY_CLOSED");
  assert.equal(await front.refused("finance.closeDay", { day: night(1) }), "NOT_ALLOWED");
  assert.equal(server.db.prepare("SELECT count(*) FROM business_days").pluck().get(), 1);
  assert.deepEqual([(await stream.next())?.data.record, (await stream.next())?.data.record], ["businessDay", "hotel"]);
  const lines = server.db.prepare("SELECT record, business_date FROM audit_log WHERE command = 'finance.closeDay' ORDER BY n").raw().all();
  assert.deepEqual(lines, [["businessDay", night(0)], ["hotel", night(0)]]);
  assert.equal((await finance.read("settings/hotel")).body.businessDate, night(1));
});
