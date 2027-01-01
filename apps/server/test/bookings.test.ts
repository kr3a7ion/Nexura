import assert from "node:assert/strict";
import { booking as bookingRead, bookings as bookingsRead, search as searchRead, toAssign as toAssignRead } from "@hms/contract/reservations/reads";
import { KEY_HEADER } from "@hms/contract/command";
import { test } from "vitest";
import { Browser } from "./hotel.ts";
import { GUEST, openForGuests, openWithRooms } from "./propertyHotel.ts";
import { countRows } from "./testServer.ts";

const VAT = (kobo: number) => Math.round(kobo * 1.075);

test("no booking before setup is finished", async () => {
  const { owner, standard, plan, today } = await openWithRooms();
  const input = { guest: GUEST, roomTypeId: standard, ratePlanId: plan, arrival: today, nights: 1, adults: 1, source: "Phone", totalKobo: VAT(3_500_000) };
  assert.equal(await owner.refused("reservations.createBooking", input), "NOT_SET_UP");
});

test("200 desks ask for the last room, and exactly one gets it", async () => {
  const { server, desk, deluxe, night, form, freeOf } = await openForGuests();
  const input = await form({ roomTypeId: deluxe, arrival: night(3), nights: 2 });
  const desks = Array.from({ length: 200 }, () => Object.assign(new Browser(server), { cookies: desk.cookies }));
  const answers = await Promise.all(desks.map((each, i) => each.send("reservations.createBooking", {
    ...input, guest: { name: `Guest ${i}`, phone: `0803 000 ${1000 + i}` }, deposit: { amountKobo: 100_000, method: "cash" },
  })));
  const said = Object.groupBy(answers, ({ body }) => body.error?.code ?? "booked");
  assert.deepEqual([said.booked?.length, said.NO_ROOM_LEFT?.length], [1, 199]);
  assert.deepEqual(await freeOf(deluxe, 6), [1, 1, 1, 0, 0, 1]);
  // Whoever was refused left nothing behind.
  const { db } = server;
  assert.deepEqual(["bookings", "guests", "folios", "payments"].map((table) => countRows(db, table)), [1, 1, 1, 1]);
  assert.equal(countRows(db, "room_nights"), 2);
});

test("pressing twice makes one booking and one deposit, and gives the same answer", async () => {
  const { server, desk, form } = await openForGuests();
  const input = await form({ deposit: { amountKobo: 1_000_000, method: "transfer", reference: "TRF-1" } });
  const press = () => desk.send("reservations.createBooking", input, { [KEY_HEADER]: "one-press-of-book" });
  const answers = [...await Promise.all([press(), press(), press()]), await press()];
  assert.equal(new Set(answers.map(({ status, body }) => status + JSON.stringify(body))).size, 1);
  assert.equal(answers[0]!.status, 200);
  assert.deepEqual(["bookings", "payments", "payment_allocations"].map((table) => countRows(server.db, table)), [1, 1, 1]);
});

test("a booking with a room, extras and a deposit reads back whole", async () => {
  const { server, today, night, reserve, show, roomIds, desk, standard } = await openForGuests();
  const totalKobo = VAT(3_500_000) * 2 + VAT(900_000) + VAT(350_000);
  const { bookingId, number } = await reserve({
    nights: 2, rooms: [{ roomId: roomIds["102"], from: today }], extras: ["Breakfast", "Fruit basket"], totalKobo,
    adults: 1, children: 1, eta: "15:30", requests: "Quiet side", isVip: true, deposit: { amountKobo: 2_000_000, method: "card", reference: "POS 88" },
  });
  assert.equal(number, "BK-2801");
  const booking = await show(bookingId);
  bookingRead.result.parse({ booking });
  assert.deepEqual(booking.rooms, [{ roomId: roomIds["102"], number: "102", from: today, until: night(2) }]);
  assert.deepEqual(
    [booking.status, booking.guestName, booking.isVip, booking.arrival, booking.departure, booking.eta, booking.requests, booking.bills[0].number],
    ["confirmed", "Ngozi Eze", true, today, night(2), "15:30", "Quiet side", "FO-2801"]);
  assert.deepEqual([booking.totalKobo, booking.paidKobo, booking.depositDueKobo], [totalKobo, 2_000_000, VAT(3_500_000) - 2_000_000]);
  assert.deepEqual(booking.extras.map(({ name, priceKobo }: any) => [name, priceKobo]), [["Breakfast", 900_000], ["Fruit basket", 350_000]]);
  const [payment] = booking.payments;
  assert.deepEqual([payment.amountKobo, payment.method, payment.reference, payment.by], [2_000_000, "card", "POS 88", "Person rsv"]);
  assert.equal(server.db.prepare("SELECT business_date FROM payments").pluck().get(), today);

  const list = bookingsRead.result.parse((await desk.read(`reservations/bookings?from=${night(2)}&nights=1`)).body);
  assert.deepEqual(list.items.map((each) => each.number), ["BK-2801"], "also on the day they leave");
  assert.deepEqual((await desk.read(`reservations/bookings?from=${night(3)}`)).body.items, []);
  for (const text of ["2801", "ngozi", "0803-123", "+234 803 123 4567"]) {
    const found = searchRead.result.parse((await desk.read(`reservations/search?text=${encodeURIComponent(text)}`)).body);
    assert.equal(found.items.length, 1, text);
  }
  assert.equal(standard, booking.roomTypeId);
});

test("the list comes in pages, by arrival", async () => {
  const { desk, night, reserve } = await openForGuests();
  for (const n of [4, 0, 2]) await reserve({ arrival: night(n) });
  const first = (await desk.read(`reservations/bookings?from=${night(0)}&limit=2`)).body;
  const second = (await desk.read(`reservations/bookings?from=${night(0)}&limit=2&after=${encodeURIComponent(first.next)}`)).body;
  assert.deepEqual([...first.items, ...second.items].map(({ arrival }: any) => arrival), [night(0), night(2), night(4)]);
  assert.equal(second.next, null);
});

test("nothing is booked silently when no single room is free for the whole stay", async () => {
  const { server, desk, today, night, reserve, whyNot, show, roomIds, freeOf, standard } = await openForGuests();
  await reserve({ rooms: [{ roomId: roomIds["101"], from: today }] });
  await reserve({ arrival: night(1), rooms: [{ roomId: roomIds["102"], from: night(1) }] });
  assert.deepEqual(await freeOf(standard, 2), [1, 1], "a room is free each night");

  const error = await whyNot({ nights: 2 });
  assert.equal(error.code, "NO_SINGLE_ROOM");
  assert.equal(countRows(server.db, "bookings"), 2);
  assert.deepEqual(error.details.split.map(({ number, from }: any) => [number, from]), [["102", today], ["101", night(1)]]);

  // The guest agrees to move.
  const rooms = error.details.split.map(({ roomId, from }: any) => ({ roomId, from }));
  const { bookingId } = await reserve({ nights: 2, rooms });
  assert.deepEqual((await show(bookingId)).rooms.map(({ number, from, until }: any) => [number, from, until]),
    [["102", today, night(1)], ["101", night(1), night(2)]]);

  const late = await whyNot({ arrival: night(5), nights: 2, rooms: [{ roomId: roomIds["101"], from: night(6) }] });
  assert.equal(late.code, "ROOM_FOR_EACH_NIGHT");
  assert.equal((await desk.send("reservations.createBooking", {})).status, 400);
});

test("a stay that lost its single room later is listed, with the best split", async () => {
  const { desk, today, night, reserve, show, roomIds } = await openForGuests();
  const waiting = await reserve({ nights: 2 });
  await reserve({ rooms: [{ roomId: roomIds["101"], from: today }] });
  const open = async () => toAssignRead.result.parse((await desk.read(`reservations/toAssign?from=${today}`)).body).items;
  assert.deepEqual((await open()).map(({ booking, freeRooms, split }) => [booking.id, freeRooms.map(({ number }) => number), split]), [[waiting.bookingId, ["102"], null]]);
  await reserve({ arrival: night(1), rooms: [{ roomId: roomIds["102"], from: night(1) }] });
  const [item] = await open();
  assert.deepEqual([item!.freeRooms, item!.split!.map(({ number }) => number)], [[], ["102", "101"]]);

  const { version } = await desk.do("reservations.assignRoom", {
    bookingId: waiting.bookingId, version: 1, rooms: item!.split!.map(({ roomId, from }) => ({ roomId, from })),
  });
  assert.equal(version, 2);
  assert.deepEqual((await show(waiting.bookingId)).rooms.map(({ number }: any) => number), ["102", "101"]);
  assert.deepEqual(await open(), []);
});

test("one guest leaves and the next arrives in the same room on the same day", async () => {
  const { night, reserve, whyNot, roomIds, deluxe, freeOf } = await openForGuests();
  const inRoom = (from: number, nights: number) => ({ roomTypeId: deluxe, arrival: night(from), nights, rooms: [{ roomId: roomIds["201"], from: night(from) }] });
  await reserve(inRoom(1, 2));
  await reserve(inRoom(3, 2));
  await reserve(inRoom(0, 1));
  assert.deepEqual(await freeOf(deluxe, 6), [0, 0, 0, 0, 0, 1]);
  const error = await whyNot(inRoom(4, 2));
  assert.deepEqual([error.code, error.details.nights], ["ROOM_TAKEN", [night(4)]]);
});

test("the price is fixed when the booking is made; the tax is the one in force on each night", async () => {
  const { owner, desk, night, reserve, show, standard, plan } = await openForGuests();
  const { bookingId } = await reserve({ arrival: night(1), nights: 2, extras: ["Breakfast"], totalKobo: VAT(7_000_000) + VAT(900_000) });
  await owner.do("property.setRoomTypePrice", { roomTypeId: standard, priceKobo: 9_900_000, from: night(0) });
  await owner.do("settings.setExtras", { version: 6, extras: [] });
  const before = await show(bookingId);
  assert.deepEqual(before.nightList.map(({ rateKobo }: any) => rateKobo), [3_500_000, 3_500_000]);
  assert.equal(before.totalKobo, VAT(7_000_000) + VAT(900_000));

  await owner.do("property.setTax", { kind: "vat", rateBp: 1000, from: night(2) });
  const after = await show(bookingId);
  assert.deepEqual(after.nightList.map(({ rateKobo, vatKobo }: any) => [rateKobo, vatKobo]), [[3_500_000, 262_500], [3_500_000, 350_000]]);
  assert.equal(after.totalKobo, before.totalKobo + 87_500);

  // A longer stay keeps its nights and pays today's price for the new one.
  const change = { bookingId, version: 1, arrival: night(1), nights: 3, ratePlanId: plan };
  const told = (await desk.send("reservations.changeDates", { ...change, totalKobo: before.totalKobo })).body.error;
  assert.equal(told?.code, "PRICE_CHANGED", "a total nobody was told");
  assert.deepEqual([(await show(bookingId)).version, (await show(bookingId)).nights], [1, 2]);
  const { version, totalKobo } = await desk.do("reservations.changeDates", { ...change, totalKobo: told.details.totalKobo });
  const longer = await show(bookingId);
  assert.deepEqual(longer.nightList.map(({ rateKobo }: any) => rateKobo), [3_500_000, 3_500_000, 9_900_000]);
  assert.deepEqual([longer.version, longer.totalKobo, longer.extras[0].priceKobo], [version, told.details.totalKobo, 1_350_000]);
  assert.equal(totalKobo, told.details.totalKobo);
});

test("each night has its own price: a dated change and a price for one night", async () => {
  const { owner, night, reserve, show, standard, plan } = await openForGuests();
  await owner.do("property.setRoomTypePrice", { roomTypeId: standard, priceKobo: 4_000_000, from: night(3) });
  await owner.do("property.setNightPrices", { ratePlanId: plan, squares: [{ roomTypeId: standard, night: night(2) }], priceKobo: 6_000_000 });
  const { bookingId } = await reserve({ arrival: night(1), nights: 3 });
  assert.deepEqual((await show(bookingId)).nightList.map(({ rateKobo }: any) => rateKobo), [3_500_000, 6_000_000, 4_000_000]);
});

test("a price the guest was not told is refused, and so are a wrong deposit, guest count or extra", async () => {
  const { server, whyNot, form, desk } = await openForGuests();
  const wrong = await whyNot({ totalKobo: 3_500_000 });
  assert.deepEqual([wrong.code, wrong.details.totalKobo, wrong.message], ["PRICE_CHANGED", 3_762_500, "The stay now costs ₦37,625.00. Tell the guest first."]);
  assert.equal((await whyNot({ deposit: { amountKobo: 3_762_501, method: "cash" } })).code, "DEPOSIT_TOO_HIGH");
  assert.equal((await whyNot({ deposit: { amountKobo: 100, method: "card" } })).message, "Enter the reference so the payment can be matched.");
  assert.equal((await whyNot({ deposit: { amountKobo: 0, method: "cash" } })).code, "INVALID_INPUT");
  assert.equal((await whyNot({ adults: 40 })).code, "TOO_MANY_GUESTS");
  assert.equal((await whyNot({ extras: ["Limousine"] })).code, "NO_SUCH_EXTRA");
  assert.equal((await whyNot({ guest: { name: "No Way To Reach" } })).message, "Enter a phone number or an email.");
  assert.equal((await whyNot({ guestId: "nobody" })).code, "NO_SUCH_GUEST");
  assert.deepEqual(["bookings", "guests", "payments", "folios"].map((table) => countRows(server.db, table)), [0, 0, 0, 0]);
  assert.equal((await desk.send("reservations.createBooking", await form())).body.number, "BK-2801", "no number was used up");
});

test("what cannot be sold cannot be booked: past, too far, closed night, short stay, plan off, wrong type, closed room", async () => {
  const { owner, night, reserve, whyNot, standard, deluxe, plan, roomIds } = await openForGuests();
  assert.equal((await whyNot({ arrival: night(-1) })).code, "IN_THE_PAST");
  assert.equal((await whyNot({ arrival: night(364), nights: 2 })).code, "TOO_FAR_AHEAD");
  const rule = (n: number, rest: object) => owner.do("property.setNightRules", { squares: [{ roomTypeId: standard, night: night(n) }], isClosed: false, minNights: 1, ...rest });
  await rule(3, { isClosed: true });
  await rule(6, { minNights: 3 });
  assert.equal((await whyNot({ arrival: night(2), nights: 2 })).code, "NOT_FOR_SALE");
  assert.match((await whyNot({ arrival: night(6), nights: 2 })).message, /at least 3 nights/);
  await reserve({ arrival: night(6), nights: 3 });
  assert.equal((await whyNot({ rooms: [{ roomId: roomIds["201"], from: night(0) }] })).code, "WRONG_ROOM_TYPE", "no free upgrade");
  await owner.do("property.closeRoom", { roomId: roomIds["201"], from: night(0), until: night(1), reason: "Broken window" });
  assert.equal((await whyNot({ roomTypeId: deluxe, arrival: night(1) })).code, "NO_ROOM_LEFT");
  assert.equal((await whyNot({ roomTypeId: deluxe, arrival: night(1), rooms: [{ roomId: roomIds["201"], from: night(1) }] })).code, "ROOM_CLOSED");
  await owner.do("property.changeRatePlan", { ratePlanId: plan, version: 1, name: "Standard Rate", roomTypeIds: [standard], isOn: false });
  assert.equal((await whyNot()).code, "NOT_FOR_SALE");
});

test("assigning: only free rooms of the type booked, and not over someone else's change", async () => {
  const { desk, today, reserve, show, roomIds } = await openForGuests();
  const { bookingId } = await reserve();
  await reserve({ rooms: [{ roomId: roomIds["101"], from: today }] });
  const assign = (room: string, version = 1) => desk.send("reservations.assignRoom", { bookingId, version, rooms: [{ roomId: roomIds[room], from: today }] });
  assert.equal((await assign("201")).body.error.code, "WRONG_ROOM_TYPE");
  const taken = (await assign("101")).body.error;
  assert.deepEqual([taken.code, taken.details.freeRooms.map(({ number }: any) => number)], ["ROOM_TAKEN", ["102"]]);
  assert.equal((await assign("102")).body.version, 2);
  const stale = (await assign("102")).body.error;
  assert.deepEqual([stale.code, stale.details.current.rooms[0].number], ["CHANGED", "102"]);
  assert.equal((await show(bookingId)).rooms[0].number, "102");
});

test("two bookings swap rooms, but not types, and not from an old screen", async () => {
  const { desk, today, reserve, show, roomIds, deluxe } = await openForGuests();
  const inRoom = (number: string, rest: object = {}) => reserve({ nights: 2, rooms: [{ roomId: roomIds[number], from: today }], ...rest });
  const [one, other, big] = [await inRoom("101"), await inRoom("102", { nights: 1 }), await inRoom("201", { roomTypeId: deluxe })];
  const swap = (a: string, b: string, version = 1) => desk.send("reservations.swapRooms", { bookings: [{ bookingId: a, version }, { bookingId: b, version }] });
  assert.equal((await swap(one.bookingId, big.bookingId)).body.error.code, "WRONG_ROOM_TYPE");
  assert.equal((await swap(one.bookingId, one.bookingId)).body.error.code, "INVALID_INPUT");
  assert.deepEqual((await swap(one.bookingId, other.bookingId)).body.versions, [2, 2]);
  assert.deepEqual([(await show(one.bookingId)).rooms[0].number, (await show(other.bookingId)).rooms[0].number], ["102", "101"]);
  assert.equal((await swap(one.bookingId, other.bookingId)).body.error.code, "CHANGED");
});

test("a change of dates: kept nights stay, dropped ones go back on sale, and added ones need a room", async () => {
  const { desk, today, night, reserve, show, freeOf, roomIds, standard, plan } = await openForGuests();
  const { bookingId } = await reserve({ nights: 3, rooms: [{ roomId: roomIds["101"], from: today }] });
  let version = 1;
  const move = async (from: number, nights: number, rest: object = {}) => {
    const { body } = await desk.send("reservations.changeDates", {
      bookingId, version, arrival: night(from), nights, ratePlanId: plan, totalKobo: nights * 3_762_500, ...rest,
    });
    if (!body.error) version = body.version;
    return body;
  };
  const roomsNow = async () => (await show(bookingId)).rooms.map(({ number, from, until }: any) => [number, from, until]);

  await move(1, 1);
  assert.deepEqual([await freeOf(standard, 4), await roomsNow()], [[2, 1, 2, 2], [["101", night(1), night(2)]]]);
  await move(0, 3);
  assert.deepEqual(await roomsNow(), [["101", today, night(3)]], "dropped nights come back");
  await reserve({ arrival: night(3), rooms: [{ roomId: roomIds["101"], from: night(3) }] });
  const { error } = await move(0, 4);
  assert.deepEqual([error.code, error.details.freeRooms.map(({ number }: any) => number)], ["ROOM_TAKEN", ["102"]]);
  assert.deepEqual(await roomsNow(), [["101", today, night(3)]], "nothing changed");
  await move(0, 4, { rooms: [{ roomId: roomIds["102"], from: night(3) }] });
  assert.deepEqual(await roomsNow(), [["101", today, night(3)], ["102", night(3), night(4)]]);
  assert.equal((await move(-1, 5)).error.code, "IN_THE_PAST");
  await move(10, 2);
  assert.deepEqual(await roomsNow(), [["102", night(10), night(12)]], "to other days, in the last room");
  assert.deepEqual(await freeOf(standard, 4), [2, 2, 2, 1]);
  const booking = await show(bookingId);
  assert.deepEqual([booking.arrival, booking.departure, booking.nights], [night(10), night(12), 2]);
});

test("a booking with no room yet grows only while one room fits all of it", async () => {
  const { owner, desk, today, night, reserve, show, roomIds, plan, standard } = await openForGuests();
  const { bookingId } = await reserve();
  await reserve({ rooms: [{ roomId: roomIds["101"], from: today }] });
  await reserve({ arrival: night(1), rooms: [{ roomId: roomIds["102"], from: night(1) }] });
  const longer = (rest: object = {}) => desk.send("reservations.changeDates", { bookingId, version: 1, arrival: today, nights: 2, ratePlanId: plan, totalKobo: 7_525_000, ...rest });
  assert.equal((await longer()).body.error.code, "NO_SINGLE_ROOM");
  assert.equal((await longer({ rooms: [{ roomId: roomIds["101"], from: night(1) }] })).body.error.code, "NOT_ONE_ROOM");
  assert.equal((await show(bookingId)).nights, 1);

  // A night closed to new bookings does not stop a guest who already has it.
  await owner.do("property.setNightRules", { squares: [{ roomTypeId: standard, night: today }], isClosed: true, minNights: 1 });
  await desk.do("reservations.assignRoom", { bookingId, version: 1, rooms: [{ roomId: roomIds["102"], from: today }] });
  await desk.do("reservations.changeDates", { bookingId, version: 2, arrival: today, nights: 2, ratePlanId: plan, totalKobo: 7_525_000, rooms: [{ roomId: roomIds["101"], from: night(1) }] });
  assert.deepEqual((await show(bookingId)).rooms.map(({ number }: any) => number), ["102", "101"]);
});

test("a stay cannot be booked long and then cut below the shortest stay", async () => {
  const { owner, desk, night, reserve, show, standard, plan } = await openForGuests();
  const setRule = (minNights: number) => owner.do("property.setNightRules", { squares: [{ roomTypeId: standard, night: night(4) }], isClosed: false, minNights });
  await setRule(3);
  const { bookingId } = await reserve({ arrival: night(4), nights: 4 });
  const cut = (from: number, nights: number, version: number) => desk.send("reservations.changeDates", {
    bookingId, version, arrival: night(from), nights, ratePlanId: plan, totalKobo: nights * 3_762_500,
  });
  const { error } = (await cut(4, 1, 1)).body;
  assert.deepEqual([error?.code, (await show(bookingId)).nights], ["NOT_FOR_SALE", 4]);
  assert.match(error.message, /at least 3 nights/);
  assert.equal((await cut(4, 3, 1)).status, 200, "still long enough");
  assert.equal((await cut(5, 1, 2)).status, 200, "without the night that asks for it");
});

test("live events about bookings and guests say what changed, and nothing about the guest", async () => {
  const { server, desk, night, reserve } = await openForGuests();
  const stream = await desk.listen();
  await stream.next();
  const before = countRows(server.db, "events");
  const { bookingId } = await reserve({
    arrival: night(9), requests: "SECRET-WORDS", deposit: { amountKobo: 100_000, method: "transfer", reference: "SECRET-REF" },
    guest: { ...GUEST, email: "secret@mail.com", address: "SECRET-STREET" },
  });
  const other = await reserve({ guest: { name: "Secret Person", phone: "0809 999 9999" } });
  await desk.do("guests.addGuestNote", { guestId: other.guestId, text: "SECRET-NOTE" });
  await desk.do("reservations.cancelBooking", { bookingId, reason: "SECRET-REASON", keptKobo: 0 });
  await desk.do("guests.mergeGuests", { keepId: (await reserve({ arrival: night(3) })).guestId, dropId: other.guestId, reason: "SECRET-JOIN" });
  const count = countRows(server.db, "events") - before;
  const heard = await Promise.all(Array.from({ length: count }, () => stream.next()));
  assert.deepEqual(new Set(heard.map((each) => each!.data.record)), new Set(["booking", "guest", "guestNote", "folio", "document", "payment", "paymentAllocation"]));
  for (const { data } of heard as { data: object }[]) assert.deepEqual(Object.keys(data).sort(), ["at", "epoch", "id", "record", "seq", "topic", "version"]);
  assert.doesNotMatch(JSON.stringify(heard), /secret|ngozi|0803 ?123|BK-|G-0/i);
});

test("details change with the version the desk saw, and the guest's own words are in no log", async () => {
  const { server, desk, reserve, show } = await openForGuests();
  const { bookingId } = await reserve({ requests: "SECRET-WORDS one" });
  const change = { bookingId, version: 1, adults: 2, children: 0, source: "Email", eta: "18:00", requests: "SECRET-WORDS two" };
  assert.equal((await desk.do("reservations.changeBooking", change)).version, 2);
  assert.equal(await desk.refused("reservations.changeBooking", change), "CHANGED");
  assert.equal(await desk.refused("reservations.changeBooking", { ...change, version: 2, adults: 30 }), "TOO_MANY_GUESTS");
  const { adults, source, eta, requests } = await show(bookingId);
  assert.deepEqual([adults, source, eta, requests], [2, "Email", "18:00", "SECRET-WORDS two"]);
  const { db } = server;
  const kept = JSON.stringify([db.prepare("SELECT before, after FROM audit_log").all(), db.prepare("SELECT data FROM outbox").all()]);
  assert.ok(kept.includes("BK-2801"));
  for (const word of ["SECRET-WORDS", GUEST.phone, GUEST.name]) assert.ok(!kept.includes(word), word);
});

test("other departments are refused, and cannot read bookings or guests", async () => {
  const { hire, form } = await openForGuests();
  const { desk } = await hire("RT");
  assert.equal(await desk.refused("reservations.createBooking", await form()), "NOT_ALLOWED");
  for (const path of ["reservations/search?text=ngozi", "guests/guests"]) assert.equal((await desk.read(path)).status, 403, path);
});

test("a booking can't be moved to end before today, but a guest who is late may still stay less long", async () => {
  const { server, desk, today, night, plan, reserve, show } = await openForGuests();
  const { bookingId } = await reserve({ nights: 5 });
  // Two days go by, and the guest has not come.
  const { db } = server;
  db.exec("DROP TRIGGER hotel_next_day");
  db.prepare("UPDATE hotel SET business_date = ?").run(night(2));
  const cut = (nights: number, version = 1) =>
    desk.send("reservations.changeDates", { bookingId, version, arrival: today, nights, ratePlanId: plan, totalKobo: VAT(3_500_000) * nights });
  for (const nights of [1, 2]) assert.equal((await cut(nights)).body.error?.code, "IN_THE_PAST");
  assert.equal((await show(bookingId)).nights, 5);
  assert.equal((await cut(3)).status, 200);
  assert.equal((await show(bookingId)).departure, night(3));
});
