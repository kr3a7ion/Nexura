// Arriving and leaving, and the clock.
import assert from "node:assert/strict";
import { test } from "vitest";
import { VAT } from "./groupHotel.ts";
import { GUEST } from "./propertyHotel.ts";
import { at, ID_CARD, openForStays } from "./stayHotel.ts";

const NIGHT = VAT(3_500_000);

test("a guest who leaves at 5 a.m. on the due day pays for the night slept and no fee", async () => {
  const { inHouse, checkOut, own, see, quoteOf, roomNow } = await openForStays();
  const bookingId = await inHouse();
  const longer = await inHouse({ nights: 2, room: "102" });
  assert.deepEqual([see(bookingId).status, roomNow("101").state], ["in house", "occupied"]);
  at(1, "05:00");
  assert.equal(quoteOf("earlyQuote", bookingId), null);
  assert.deepEqual(checkOut(bookingId), { owedBackKobo: 0, openLaundry: [] });
  const { lines, totalKobo, dueKobo } = own(bookingId);
  assert.deepEqual(lines.map(({ kind, charge, amountKobo }: any) => [kind, charge, amountKobo]), [["room", "posted", 3_500_000]]);
  assert.deepEqual([totalKobo, dueKobo, see(bookingId).status, see(bookingId).checkedOutAt], [NIGHT, 0, "departed", Date.now()]);
  assert.deepEqual([roomNow("101").state, roomNow("101").bookingId], ["dirty", null]);
  at(2, "05:00");
  assert.deepEqual(checkOut(longer), { owedBackKobo: 0, openLaundry: [] });
  assert.equal(own(longer).totalKobo, NIGHT * 2, "also the last night, which the books are not past yet");
});

test("at 7 a.m., with yesterday still open, today's guests check in and out", async () => {
  const { server, inHouse, reserve, night, checkIn, checkOut, see, read, run, walkingIn, setCleaning } = await openForStays();
  const leaving = await inHouse();
  const sameDay = await reserve({ arrival: night(1) });
  at(1, "07:00");
  const now = read("frontOffice.today", {});
  assert.deepEqual([now.workingDay, now.checkOutDay, now.arrivals.map(({ id }: any) => id), now.inHouse.length], [night(1), night(1), [sameDay.bookingId], 1]);
  checkOut(leaving);
  assert.throws(() => checkIn(sameDay.bookingId), { code: "ROOM_NOT_CLEAN" });
  setCleaning("101", "clean");
  checkIn(sameDay.bookingId);
  const { bookingId, number } = run("frontOffice.walkIn", walkingIn({ room: "102" }));
  assert.match(number, /\d/);
  assert.deepEqual([see(bookingId).arrival, see(bookingId).departure, see(bookingId).source], [night(1), night(2), "Walk-in"]);
  assert.equal(server.db.prepare("SELECT business_date FROM hotel").pluck().get(), night(0), "nobody closed the day");
  at(2, "11:00");
  checkOut(bookingId);
  checkOut(sameDay.bookingId);
  assert.equal(read("frontOffice.today", {}).departed.length, 2, "only those who left today");
});

test("a walk-in at 1 a.m. buys the night that is not over, and leaves the same calendar day", async () => {
  const { night, run, walkingIn, see, checkOut } = await openForStays();
  at(1, "01:00");
  const { bookingId } = run("frontOffice.walkIn", walkingIn());
  assert.deepEqual([see(bookingId).arrival, see(bookingId).departure], [night(0), night(1)]);
  at(1, "10:00");
  assert.deepEqual(checkOut(bookingId), { owedBackKobo: 0, openLaundry: [] });
});

test("the total told at check-in is the final one when nothing changes, with extras", async () => {
  const { reserve, arriving, run, see, own, checkOut } = await openForStays();
  const { bookingId } = await reserve({ nights: 3, extras: ["Breakfast", "Fruit basket"], totalKobo: VAT(3_500_000) * 3 + VAT(450_000 * 3) + VAT(350_000) });
  const input = arriving(bookingId);
  const { receiptNumber, receiptId, version } = run("frontOffice.checkIn", input);
  assert.deepEqual([receiptNumber, typeof receiptId, version], ["RCT-00001", "string", see(bookingId).version]);
  assert.equal(see(bookingId).totalKobo, input.totalKobo);
  at(3, "10:00");
  checkOut(bookingId);
  assert.deepEqual([see(bookingId).totalKobo, own(bookingId).totalKobo, own(bookingId).dueKobo], [input.totalKobo, input.totalKobo, 0]);
});

test("check-in is refused too early, twice, after a change, for another person, with an expired ID, without the deposit or for more than is due", async () => {
  const { reserve, night, arriving, run, checkIn, see, server } = await openForStays();
  const later = await reserve({ arrival: night(1) });
  assert.throws(() => checkIn(later.bookingId), { code: "NOT_DUE" });
  const { bookingId } = await reserve({ nights: 2 });
  const input = arriving(bookingId);
  const refused = (choices: object, code: string) => assert.throws(() => run("frontOffice.checkIn", { ...input, ...choices }), { code });
  const passport = { ...ID_CARD, type: "International Passport" };
  refused({ version: input.version + 1 }, "CHANGED");
  refused({ guest: { ...GUEST, name: "Somebody Else" } }, "OTHER_NAME");
  refused({ idCard: { ...passport, expiresOn: night(-1) } }, "ID_EXPIRED");
  refused({ payments: [] }, "DEPOSIT_DUE");
  refused({ payments: [{ amountKobo: NIGHT - 1, method: "cash" }] }, "DEPOSIT_DUE");
  refused({ payments: [{ amountKobo: NIGHT * 2 + 1, method: "cash" }] }, "TOO_MUCH");
  refused({ totalKobo: input.totalKobo - 1 }, "PRICE_CHANGED");
  refused({ adults: 50 }, "TOO_MANY_GUESTS");
  refused({ roomId: "nowhere" }, "NO_SUCH_ROOM");
  assert.throws(() => run("frontOffice.checkIn", { ...input, idCard: passport }), /date the ID expires/);
  assert.throws(() => run("frontOffice.checkIn", { ...input, idCard: { ...ID_CARD, isSeen: false } }), /seen the ID/);
  assert.deepEqual([see(bookingId).status, see(bookingId).version, see(bookingId).paidKobo], ["confirmed", input.version, 0]);
  for (const table of ["guest_ids", "door_keys", "documents", "payments"]) assert.equal(server.db.prepare(`SELECT count(*) FROM ${table}`).pluck().get(), 0, table);
  run("frontOffice.checkIn", { ...input, payments: [{ amountKobo: NIGHT, method: "cash" }], idCard: { ...passport, expiresOn: night(0) } });
  refused({}, "NOT_ARRIVING");
});

test("a booking whose nights have all passed can't be checked in", async () => {
  const { reserve, checkIn } = await openForStays();
  const { bookingId } = await reserve();
  at(1, "15:00");
  assert.throws(() => checkIn(bookingId), { code: "NO_NIGHTS_LEFT" });
});

test("a walk-in that is refused at the last step leaves no booking, guest, key or money", async () => {
  const { server, run, walkingIn } = await openForStays();
  const input = walkingIn();
  assert.throws(() => run("frontOffice.walkIn", { ...input, payments: [{ amountKobo: NIGHT + 1, method: "cash" }] }), { code: "TOO_MUCH" });
  for (const table of ["bookings", "guests", "room_nights", "guest_ids", "door_keys", "payments"]) assert.equal(server.db.prepare(`SELECT count(*) FROM ${table}`).pluck().get(), 0, table);
  assert.equal(run("frontOffice.walkIn", input).receiptNumber, "RCT-00001");
});

test("no room is given out dirty, being cleaned, closed or with someone in it", async () => {
  const { reserve, checkIn, inHouse, setCleaning, run, roomIds, today, roomNow, walkingIn, owner } = await openForStays();
  const { bookingId } = await reserve();
  const refused = (code: string) => {
    assert.throws(() => checkIn(bookingId), { code });
    assert.throws(() => run("frontOffice.walkIn", walkingIn()), { code });
  };
  for (const state of ["dirty", "cleaning"] as const) {
    setCleaning("101", state);
    refused("ROOM_NOT_CLEAN");
    assert.equal(roomNow("101").state, state);
  }
  setCleaning("101", "inspected");
  const { closureId } = await owner.do("property.closeRoom", { roomId: roomIds["101"], from: today, until: null, reason: "No water" });
  refused("ROOM_CLOSED");
  assert.equal(roomNow("101").state, "closed");
  await owner.do("property.reopenRoom", { closureId });
  // Nobody works in a room and leaves it clean.
  refused("ROOM_NOT_CLEAN");
  setCleaning("101", "clean");
  const inside = await inHouse();
  refused("ROOM_OCCUPIED");
  setCleaning("101", "dirty");
  assert.deepEqual([roomNow("101").state, roomNow("101").bookingId, roomNow("101").cleaning], ["occupied", inside, "dirty"]);
  assert.equal(await owner.refused("property.closeRoom", { roomId: roomIds["101"], from: today, until: null, reason: "No water" }), "GUEST_INSIDE");
  checkIn(bookingId, { room: "102" });
});

test("a room with a guest who should have left can't be closed or removed", async () => {
  const { inHouse, extend, payAll, checkOut, run, roomIds, night } = await openForStays();
  const bookingId = await inHouse();
  const close = (from: string) => run("property.closeRoom", { roomId: roomIds["101"], from, until: null, reason: "No water" });
  const remove = () => run("property.removeRoom", { roomId: roomIds["101"] });
  at(1, "10:00");
  assert.throws(remove, { code: "IN_USE" }, "due today, and still in it");
  at(2, "10:00");
  assert.throws(() => close(night(2)), { code: "GUEST_INSIDE" });
  assert.throws(remove, { code: "IN_USE" });
  extend(bookingId, 1);
  run("property.reopenRoom", { closureId: close(night(2)).closureId });
  payAll(bookingId);
  checkOut(bookingId);
  remove();
});

test("a guest who has not left after the due day keeps the room closed to the next one", async () => {
  const { inHouse, reserve, night, checkIn, checkOut, read } = await openForStays();
  const staying = await inHouse();
  const { bookingId } = await reserve({ arrival: night(1) });
  at(1, "15:00");
  assert.throws(() => checkIn(bookingId), { code: "ROOM_OCCUPIED" });
  assert.ok(!read("frontOffice.roomsFor", { bookingId }).items.some(({ number }: any) => number === "101"));
  assert.deepEqual(checkOut(staying), { owedBackKobo: 0, openLaundry: [] });
});

test("nobody leaves days late without the nights being paid, or a reason that the audit log keeps", async () => {
  const { server, front, frontSignsIn, inHouse, extend, checkOut, payAll, see } = await openForStays();
  const bookingId = await inHouse();
  const other = await inHouse({ room: "102" });
  at(4, "10:00");
  const overdue = (nights: number) => (err: any) => err.code === "OVERDUE" && err.details.nights === nights && err.message.includes(nights === 1 ? "1 night since" : `${nights} nights since`);
  assert.throws(() => checkOut(bookingId), overdue(3));
  assert.equal(see(bookingId).status, "in house");
  extend(bookingId, 2);
  payAll(bookingId);
  assert.throws(() => checkOut(bookingId), overdue(1));
  extend(bookingId, 1);
  payAll(bookingId);
  checkOut(bookingId, "Not needed");
  assert.deepEqual([see(bookingId).totalKobo, see(bookingId).nightList.length], [NIGHT * 4, 4], "each night once");

  await frontSignsIn();
  await front.do("frontOffice.checkOut", { bookingId: other, overdueReason: "The road was flooded" });
  assert.equal(see(other).totalKobo, NIGHT);
  const last = server.db.prepare("SELECT after FROM audit_log WHERE record = 'booking' AND record_id = ? ORDER BY n DESC LIMIT 1").pluck();
  const { overdueReason, departure, checkedOutAt } = JSON.parse(last.get(other) as string);
  assert.deepEqual([overdueReason, departure, checkedOutAt], ["The road was flooded", see(other).departure, Date.now()]);
  const kept = server.db.prepare("SELECT overdue_reason FROM bookings WHERE id = ?").pluck();
  assert.deepEqual([kept.get(bookingId), kept.get(other)], [null, "The road was flooded"], "a reason that was not needed is not kept");
  assert.ok(!JSON.stringify(server.db.prepare("SELECT * FROM outbox").all()).includes("flooded"), "a guest's own business stays in the hotel");
});

test("nobody leaves while money is owed, until it is paid or a company takes it", async () => {
  const { inHouse, checkOut, own, charge, payAll, see, toCompany, run, roomNow, server } = await openForStays();
  const bookingId = await inHouse();
  await charge(own(bookingId).id, 100_000);
  at(1, "10:00");
  const before = see(bookingId);
  assert.throws(() => checkOut(bookingId), (err: any) => err.code === "OWED" && err.details.dueKobo === VAT(100_000) && err.details.folioId === own(bookingId).id);
  assert.deepEqual([see(bookingId), roomNow("101").state, server.db.prepare("SELECT count(*) FROM door_keys WHERE ended_at IS NOT NULL").pluck().get()], [before, "occupied", 0]);
  payAll(bookingId);
  checkOut(bookingId);

  at(0, "15:00");
  const other = await inHouse({ room: "102" });
  await charge(own(other).id, 100_000);
  const { totalKobo } = see(other);
  run("finance.billCompany", await toCompany(other));
  at(1, "10:00");
  assert.deepEqual(checkOut(other), { owedBackKobo: 0, openLaundry: [] });
  assert.equal(see(other).totalKobo, totalKobo);
});

test("after check-out only a late charge goes on the bill, and says what it is", async () => {
  const { inHouse, checkOut, own, chargeFor, run, see } = await openForStays();
  const bookingId = await inHouse();
  const { id: folioId } = own(bookingId);
  const input = chargeFor(folioId, 200_000);
  assert.throws(() => run("finance.postLateCharge", input), { code: "NOT_DEPARTED" });
  at(1, "10:00");
  checkOut(bookingId);
  assert.throws(() => run("finance.postCharge", input), { code: "NOT_OPEN" });
  assert.deepEqual(run("finance.postLateCharge", input).dueKobo, VAT(200_000));
  assert.equal(own(bookingId).lines.at(-1).description, "Dinner, after check-out");
  for (const name of ["checkOut", "moveRoom", "extendStay", "leaveEarly"]) {
    const rest = { checkOut: {}, moveRoom: { roomId: "x", reason: "Any", totalKobo: 0 }, extendStay: { nights: 1, totalKobo: 0 }, leaveEarly: { reason: "Any", totalKobo: 0 } }[name]!;
    assert.throws(() => run(`frontOffice.${name}`, { bookingId, ...(name !== "checkOut" && { version: see(bookingId).version }), ...rest }), { code: "NOT_IN_HOUSE" });
  }
});

test("a guest's own money on another bill comes back at check-out, and what is too much is owed back", async () => {
  const { reserve, checkIn, checkOut, leaveEarly, quoteOf, own, see, toCompany, run, billOf } = await openForStays();
  const { bookingId } = await reserve({ nights: 2 });
  const paid = NIGHT * 2 - 100_000;
  checkIn(bookingId, { payments: [{ amountKobo: paid, method: "cash" }] });
  // The company takes lines that are mostly paid, and the money moves with them.
  const { folioId } = run("finance.billCompany", await toCompany(bookingId));
  assert.deepEqual([billOf(folioId).paidKobo, own(bookingId).paidKobo], [paid, 0]);
  at(1, "10:00");
  const fee = VAT(1_750_000);
  assert.equal(quoteOf("earlyQuote", bookingId).feePaidBy, "Zuma Ltd");
  leaveEarly(bookingId);
  assert.equal(own(bookingId).paidKobo, paid - NIGHT - fee, "the desk sees it before the guest leaves");
  assert.deepEqual(checkOut(bookingId), { owedBackKobo: paid - NIGHT - fee, openLaundry: [] });
  const { totalKobo, paidKobo } = billOf(folioId);
  assert.deepEqual([totalKobo, paidKobo, own(bookingId).paidKobo, see(bookingId).totalKobo], [NIGHT + fee, NIGHT + fee, paid - NIGHT - fee, NIGHT + fee]);
});

test("a guest's money that a company's bill no longer needs, after a lower room, comes back at an ordinary check-out", async () => {
  const { reserve, deluxe, pay, checkIn, checkOut, run, own, billOf, toCompany } = await openForStays();
  const { bookingId } = await reserve({ roomTypeId: deluxe });
  const paid = VAT(5_500_000) - 100_000;
  await pay(own(bookingId).id, paid);
  const { folioId } = run("finance.billCompany", await toCompany(bookingId));
  checkIn(bookingId, { room: "101", lowerRoomReason: "The air conditioner broke" });
  assert.deepEqual([billOf(folioId).totalKobo, billOf(folioId).paidKobo, own(bookingId).paidKobo], [NIGHT, paid, 0]);
  at(1, "10:00");
  assert.deepEqual(checkOut(bookingId), { owedBackKobo: paid - NIGHT, openLaundry: [] });
  assert.deepEqual([billOf(folioId).dueKobo, own(bookingId).dueKobo], [0, NIGHT - paid]);
});
