// Moving, staying longer and leaving early.
import assert from "node:assert/strict";
import { test } from "vitest";
import { atDesk } from "./desk.ts";
import { VAT } from "./groupHotel.ts";
import { at, openForStays } from "./stayHotel.ts";

const NIGHT = VAT(3_500_000);

test("a move that meets another booking is refused with the free rooms, and changes nothing", async () => {
  const { inHouse, reserve, roomIds, night, moveTo, see, server, roomNow, run } = await openForStays();
  const bookingId = await inHouse({ nights: 3 });
  await reserve({ arrival: night(2), rooms: [{ roomId: roomIds["102"], from: night(2) }] });
  const before = [see(bookingId), roomNow("101"), roomNow("102"), server.db.prepare("SELECT * FROM door_keys").all()];
  assert.throws(() => moveTo(bookingId, "102"), (err: any) => {
    assert.deepEqual([err.code, err.details.nights], ["ROOM_TAKEN", [night(2)]]);
    assert.ok(err.details.freeRooms.some(({ number }: any) => number === "110"));
    return true;
  });
  assert.throws(() => moveTo(bookingId, "101"), { code: "SAME_ROOM" });
  assert.throws(() => moveTo(bookingId, "110", { version: 1 }), { code: "CHANGED" });
  run("housekeeping.setCleaning", { roomId: roomIds["111"], state: "dirty" });
  assert.throws(() => moveTo(bookingId, "111"), { code: "ROOM_NOT_CLEAN" });
  assert.deepEqual([see(bookingId), roomNow("101"), roomNow("102"), server.db.prepare("SELECT * FROM door_keys").all()], before);
});

test("a move to a dearer type costs its price from tonight on, and a move to a cheaper one takes nothing off, leaves the old room dirty and changes the keys", async () => {
  const { inHouse, moveTo, see, roomNow, keysOf, roomIds, freeOf, deluxe, checkOut, payAll } = await openForStays();
  const bookingId = await inHouse({ nights: 2 });
  const { totalKobo } = see(bookingId);
  at(1, "12:00");
  assert.throws(() => moveTo(bookingId, "201", { totalKobo }), { code: "PRICE_CHANGED" });
  assert.equal(see(bookingId).roomId, roomIds["101"]);
  moveTo(bookingId, "201");
  const after = see(bookingId);
  assert.deepEqual([after.totalKobo, after.roomId, after.nightList.map(({ roomId }: any) => roomId)], [NIGHT + VAT(5_500_000), roomIds["201"], [roomIds["101"], roomIds["201"]]]);
  assert.match(after.notes[0].text, /Noisy lift/);
  assert.deepEqual([roomNow("101").state, roomNow("201").state], ["dirty", "occupied"]);
  const keys = keysOf(bookingId);
  assert.deepEqual(keys.map(({ roomNumber, kind, endedAt }: any) => [roomNumber, kind, endedAt !== null]).sort(),
    [["101", "card", true], ["101", "code", true], ["201", "card", false], ["201", "code", false]]);
  assert.deepEqual(freeOf(deluxe, 1, 1), [0]);
  moveTo(bookingId, "102");
  assert.equal(see(bookingId).totalKobo, NIGHT + VAT(5_500_000));
  at(2, "10:00");
  payAll(bookingId);
  checkOut(bookingId);
});

test("a cheaper room at check-in is no way to a dearer one for less, by a move or by more nights", async () => {
  const { reserve, arriving, run, moveTo, extend, quoteOf, see, deluxe, form, walkingIn, roomIds, setCleaning } = await openForStays();
  const suite = VAT(5_500_000);
  const { bookingId } = await reserve({ roomTypeId: deluxe, nights: 1, totalKobo: (await form({ roomTypeId: deluxe })).totalKobo });
  run("frontOffice.checkIn", { ...arriving(bookingId), lowerRoomReason: "The air conditioner broke" });
  assert.equal(see(bookingId).totalKobo, NIGHT);
  assert.throws(() => moveTo(bookingId, "201", { totalKobo: NIGHT }), { code: "PRICE_CHANGED" });
  moveTo(bookingId, "201");
  assert.equal(see(bookingId).totalKobo, suite);
  moveTo(bookingId, "110");
  setCleaning("201", "clean");

  const { bookingId: walkIn } = run("frontOffice.walkIn", walkingIn({ room: "102" }));
  assert.throws(() => moveTo(walkIn, "201", { totalKobo: NIGHT }), { code: "PRICE_CHANGED" });
  const roomId = roomIds["201"];
  const { addedKobo, totalKobo } = quoteOf("extendQuote", walkIn, { nights: 2, roomId });
  assert.deepEqual([addedKobo, totalKobo], [suite * 2, NIGHT + suite * 2]);
  assert.throws(() => extend(walkIn, 2, { roomId }), { code: "PRICE_CHANGED" });
  extend(walkIn, 2, { roomId, totalKobo });
  assert.equal(see(walkIn).totalKobo, NIGHT + suite * 2);
});

test("a better room for the old price needs a manager's yes", async () => {
  const { inHouse, moveTo, see, read, server, hire, front, aDayPasses } = await openForStays();
  const bookingId = await inHouse();
  moveTo(bookingId, "201");
  const { totalKobo } = read("reservations.rateQuote", { bookingId, rateKobo: 3_500_000 }).quote;
  const { approvalId } = await front.do("reservations.changeRate", { bookingId, rateKobo: 3_500_000, totalKobo, reason: "No water in the old room" });
  assert.equal(see(bookingId).totalKobo, VAT(5_500_000), "until then it costs its price");
  const { personId } = await hire("MGT");
  aDayPasses();
  atDesk(server.db, personId).run("approvals.approve", { approvalId });
  assert.deepEqual([see(bookingId).totalKobo, see(bookingId).rooms.at(-1).number], [NIGHT, "201"]);
});

test("a company pays for a dearer room only up to its credit, at check-in and after a move", async () => {
  const { reserve, toCompany, run, checkIn, moveTo, see } = await openForStays(VAT(5_000_000));
  const { bookingId } = await reserve();
  run("finance.billCompany", await toCompany(bookingId));
  assert.throws(() => checkIn(bookingId, { room: "201" }), { code: "OVER_CREDIT_LIMIT" });
  checkIn(bookingId);
  assert.throws(() => moveTo(bookingId, "201"), { code: "OVER_CREDIT_LIMIT" });
  assert.equal(see(bookingId).totalKobo, NIGHT);
});

test("a guest who agreed to change rooms during the stay keeps that plan at check-in and at the move", async () => {
  const { reserve, checkIn, moveTo, see, roomIds, night } = await openForStays();
  const { bookingId } = await reserve({ nights: 3, rooms: [{ roomId: roomIds["101"], from: night(0) }, { roomId: roomIds["102"], from: night(1) }] });
  checkIn(bookingId);
  const plan = [roomIds["101"], roomIds["102"], roomIds["102"]];
  const rooms = () => see(bookingId).nightList.map(({ roomId }: any) => roomId);
  assert.deepEqual([rooms(), see(bookingId).roomId], [plan, roomIds["101"]]);
  at(1, "12:00");
  moveTo(bookingId, "102");
  assert.deepEqual([rooms(), see(bookingId).roomId], [plan, roomIds["102"]]);
});

test("a stay gets longer at the price of each added night, in the same room or in another from then on", async () => {
  const { inHouse, extend, see, read, night, owner, plan, standard, roomIds, checkOut, payAll, moveTo, reserve, keysOf, quoteOf } = await openForStays();
  const bookingId = await inHouse();
  const told = quoteOf("extendQuote", bookingId, { nights: 2 }).totalKobo;
  // A night gets dearer after the desk told the guest the price. That it is closed to new bookings does not count for one who is in.
  await owner.do("property.setNightRules", { squares: [{ roomTypeId: standard, night: night(1) }], isClosed: true, minNights: 1 });
  await owner.do("property.setNightPrices", { ratePlanId: plan, squares: [{ roomTypeId: standard, night: night(1) }], priceKobo: 9_000_000 });
  assert.throws(() => extend(bookingId, 2, { totalKobo: told }), { code: "PRICE_CHANGED" });
  assert.deepEqual(quoteOf("extendQuote", bookingId, { nights: 2 }).added, [{ night: night(1), rateKobo: 9_000_000 }, { night: night(2), rateKobo: 3_500_000 }]);
  extend(bookingId, 2);
  assert.deepEqual([see(bookingId).departure, see(bookingId).totalKobo, see(bookingId).nightList.map(({ rateKobo }: any) => rateKobo)], [night(3), NIGHT * 2 + VAT(9_000_000), [3_500_000, 9_000_000, 3_500_000]]);
  assert.ok(keysOf(bookingId).every(({ validUntil }: any) => validUntil === Date.parse(`${night(3)}T11:00:00+01:00`)));

  await reserve({ arrival: night(3), rooms: [{ roomId: roomIds["101"], from: night(3) }] });
  const before = see(bookingId);
  assert.throws(() => extend(bookingId, 1), (err: any) => err.code === "ROOM_TAKEN" && err.details.freeRooms.length > 0 && err.details.nights[0] === night(3));
  assert.throws(() => extend(bookingId, 1, { totalKobo: NIGHT }), { code: "ROOM_TAKEN" });
  assert.throws(() => extend(bookingId, 1, { roomId: roomIds["102"], totalKobo: NIGHT }), { code: "PRICE_CHANGED" });
  assert.deepEqual(see(bookingId), before);
  extend(bookingId, 1, { roomId: roomIds["102"] });
  assert.deepEqual([see(bookingId).roomId, see(bookingId).nightList.at(-1).roomId], [roomIds["101"], roomIds["102"]]);
  at(3, "11:00");
  moveTo(bookingId, "102");
  at(4, "11:00");
  payAll(bookingId);
  checkOut(bookingId);
  assert.equal(see(bookingId).totalKobo, NIGHT * 3 + VAT(9_000_000));
});

test("a group's guest stays longer at the agreed price where the group still holds a room, and at the night's own price after", async () => {
  const { holdGroup, pickUp, extend, quoteOf, checkIn, see, owner, plan, standard, night } = await openForStays();
  const { groupId } = await holdGroup({ arrival: night(0), nights: 2, cutoff: night(0), rooms: [{ roomTypeId: standard, rooms: 2 }] });
  const { bookingId } = await pickUp(groupId, 1, { arrival: night(0), nights: 1 });
  checkIn(bookingId, { payments: [], guest: { name: "Guest 1", phone: "0803 555 2233" } });
  await owner.do("property.setNightPrices", { ratePlanId: plan, squares: [1, 2].map((n) => ({ roomTypeId: standard, night: night(n) })), priceKobo: 9_000_000 });
  const { added } = quoteOf("extendQuote", bookingId, { nights: 2 });
  assert.deepEqual(added.map(({ rateKobo }: any) => rateKobo), [3_500_000, 9_000_000]);
  extend(bookingId, 2);
  assert.deepEqual(see(bookingId).nightList.map(({ rateKobo }: any) => rateKobo), [3_500_000, 3_500_000, 9_000_000]);
});

test("a full hotel has no night more to give", async () => {
  const { inHouse, extend, holdGroup, night, standard, see } = await openForStays();
  const bookingId = await inHouse();
  await holdGroup({ arrival: night(1), nights: 1, cutoff: night(0), rooms: [{ roomTypeId: standard, rooms: 12 }] });
  assert.throws(() => extend(bookingId, 1), { code: "NO_ROOM_LEFT" });
  assert.equal(see(bookingId).departure, night(1));
});

test("a guest who stayed on without saying so still pays for the night, when the desk extends it", async () => {
  const { inHouse, extend, payAll, checkOut, see, own, moveTo } = await openForStays();
  const bookingId = await inHouse();
  at(2, "09:00");
  assert.throws(() => moveTo(bookingId, "102"), { code: "NO_NIGHTS_LEFT" });
  extend(bookingId, 1);
  assert.equal(own(bookingId).dueKobo, NIGHT);
  payAll(bookingId);
  checkOut(bookingId);
  assert.deepEqual([see(bookingId).totalKobo, see(bookingId).nightList.length], [NIGHT * 2, 2]);
});

test("leaving early takes off the unused nights and adds the fee, which the shortest stay does not stop", async () => {
  const { server, run, inHouse, leaveEarly, quoteOf, checkOut, see, own, owner, night, freeOf, standard } = await openForStays();
  const bookingId = await inHouse({ nights: 4 });
  await owner.do("property.setNightRules", { squares: [0, 1, 2, 3].map((n) => ({ roomTypeId: standard, night: night(n) })), isClosed: true, minNights: 4 });
  at(1, "10:00");
  const fee = VAT(1_750_000);
  assert.throws(() => checkOut(bookingId), { code: "EARLY" });
  assert.deepEqual(quoteOf("earlyQuote", bookingId), { unusedNights: 3, offKobo: NIGHT * 3, feeKobo: fee, feePaidBy: "Ngozi Eze", totalKobo: NIGHT + fee });
  assert.throws(() => leaveEarly(bookingId, { totalKobo: NIGHT }), { code: "PRICE_CHANGED" });
  leaveEarly(bookingId);
  assert.equal(quoteOf("earlyQuote", bookingId), null);
  assert.throws(() => run("frontOffice.leaveEarly", { bookingId, version: see(bookingId).version, reason: "Again", totalKobo: 0 }), { code: "NOT_EARLY" });
  assert.deepEqual([see(bookingId).status, see(bookingId).departure, see(bookingId).totalKobo], ["in house", night(1), NIGHT + fee]);
  assert.deepEqual(freeOf(standard, 1, 3), [12, 12, 12]);
  assert.deepEqual(checkOut(bookingId), { owedBackKobo: NIGHT * 3 - fee });
  assert.equal(own(bookingId).lines.filter(({ description }: any) => description === "Fee for leaving early").length, 1);
  assert.equal(server.db.prepare("SELECT count(*) FROM room_nights WHERE occupies = 1 AND night >= ?").pluck().get(night(1)), 0);
});

test("a guest who leaves on the day of arrival pays the first night, and the room is on sale again", async () => {
  const { inHouse, leaveEarly, checkOut, see, freeOf, standard } = await openForStays();
  const one = await inHouse();
  checkOut(one);
  assert.equal(see(one).totalKobo, NIGHT, "one night has no unused ones");
  const two = await inHouse({ nights: 2, room: "102" });
  leaveEarly(two);
  checkOut(two);
  assert.equal(see(two).totalKobo, NIGHT + VAT(1_750_000));
  assert.deepEqual(freeOf(standard, 0, 2), [12, 12]);
});

test("a better room costs at least its own price, also when a group pays, and a lower one needs a reason", async () => {
  const { reserve, deluxe, run, arriving, see, holdGroup, pickUp, standard, night, roomIds, form, checkIn, checkOut, setCleaning } = await openForStays();
  const { bookingId } = await reserve({ nights: 2 });
  const better = arriving(bookingId, { room: "201" });
  assert.equal(better.totalKobo, VAT(5_500_000) * 2);
  run("frontOffice.checkIn", better);
  assert.deepEqual([see(bookingId).totalKobo, see(bookingId).roomTypeId], [VAT(5_500_000) * 2, standard]);

  const { bookingId: lower } = await reserve({ arrival: night(5), roomTypeId: deluxe, totalKobo: (await form({ arrival: night(5), roomTypeId: deluxe })).totalKobo });
  const { groupId } = await holdGroup({ rooms: [{ roomTypeId: standard, rooms: 2 }] });
  const { bookingId: groups } = await pickUp(groupId, 1);
  at(5, "15:00");
  checkOut(bookingId, "Left on time, and nobody checked them out");
  setCleaning("201", "inspected");
  const down = arriving(lower, { room: "102" });
  assert.equal(down.totalKobo, NIGHT);
  assert.throws(() => run("frontOffice.checkIn", down), { code: "REASON_NEEDED" });
  run("frontOffice.checkIn", { ...down, lowerRoomReason: "The air conditioner broke" });
  assert.match(see(lower).notes[0].text, /air conditioner/);
  const before = see(groups).totalKobo;
  assert.equal(before, NIGHT * 2);
  checkIn(groups, { room: "201", payments: [], guest: { name: "Guest 1", phone: "0803 555 2233" } });
  assert.deepEqual([see(groups).totalKobo, see(groups).roomId], [VAT(5_500_000) * 2, roomIds["201"]]);
});

test("a late check-out lets the keys work longer, and an ordered one does so by itself", async () => {
  const { reserve, arriving, run, read, see, night, owner, server, inHouse, keysOf } = await openForStays();
  const end = (time: string) => Date.parse(`${night(1)}T${time}:00+01:00`);
  const ends = (bookingId: string) => keysOf(bookingId).map(({ validUntil }: any) => validUntil);
  const bookingId = await inHouse();
  const late = (leavesBy: string) => run("frontOffice.setLateCheckout", { bookingId, version: see(bookingId).version, leavesBy });
  assert.throws(() => late("10:59"), { code: "TOO_SOON" });
  late("16:00");
  assert.deepEqual([see(bookingId).leavesBy, ends(bookingId)], ["16:00", [end("16:00"), end("16:00")]]);

  const { version } = server.db.prepare("SELECT version FROM hotel").get() as { version: number };
  await owner.do("settings.setExtras", { version, extras: [{ name: "Late check-out", priceKobo: 1_000_000, per: "stay" }] });
  const ordered = await reserve({ extras: ["Late check-out"], totalKobo: NIGHT + VAT(1_000_000) });
  run("frontOffice.checkIn", arriving(ordered.bookingId, { room: "102" }));
  assert.deepEqual([see(ordered.bookingId).leavesBy, ends(ordered.bookingId)[0]], ["14:00", end("14:00")]);
});

test("a discount at check-out also counts the last night, which no close of the day has posted", async () => {
  const { inHouse, own, run, see, checkOut } = await openForStays();
  const bookingId = await inHouse();
  at(1, "09:00");
  const discount = { folioId: own(bookingId).id, amountKobo: 300_000, reason: "Loyal guest" };
  assert.equal(run("finance.giveDiscount", discount).approvalId, null);
  assert.deepEqual(own(bookingId).lines.map(({ kind, charge }: any) => [kind, charge]), [["room", "posted"], ["discount", "posted"]]);
  assert.deepEqual(checkOut(bookingId), { owedBackKobo: 300_000 });
  assert.equal(see(bookingId).totalKobo, NIGHT - 300_000);
});
