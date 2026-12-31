import assert from "node:assert/strict";
import { waitlist as waitlistRead } from "@hms/contract/reservations/waitlist";
import { test } from "vitest";
import { addClosure } from "../src/modules/property/closures.ts";
import { saveJobs } from "../src/runner/changes.ts";
import { endWhatIsOver } from "../src/modules/reservations/endHolds.ts";
import { workingDay } from "../src/kernel/businessDate.ts";
import { openForGuests } from "./propertyHotel.ts";
import { quickParts } from "./testParts.ts";
import { countRows, currentEpoch, startTestServer } from "./testServer.ts";

const VAT = (kobo: number) => Math.round(kobo * 1.075);
const HOUR = 60 * 60_000;
const ADA = { name: "Ada Obi", phone: "0803 111 2222" };

/** One Deluxe room, which everybody here waits for from night 1 on. */
async function openWithList() {
  const hotel = await openForGuests();
  const { server, desk, night, deluxe, plan } = hotel;
  const { db } = server;
  const add = async (name: string, choices: Record<string, unknown> = {}) => (await desk.do("reservations.addToWaitlist", {
    name, phone: "0805 000 1111", roomTypeId: deluxe, arrival: night(1), nights: 2, source: "Referral", ...choices,
  })).entryId as string;
  const list = async () => waitlistRead.result.parse((await desk.read("reservations/waitlist")).body).items;
  const find = async (entryId: string) => (await list()).find(({ id }) => id === entryId)!;
  /** Sends a command about an entry, with its version now. */
  const act = async (name: string, entryId: string, more: Record<string, unknown> = {}) =>
    desk.send(`reservations.${name}`, { entryId, version: (await find(entryId)).version, ...more });
  const must = async (name: string, entryId: string, more?: Record<string, unknown>) => {
    const { status, body } = await act(name, entryId, more);
    assert.equal(status, 200, JSON.stringify(body));
    return body;
  };
  const why = async (name: string, entryId: string, more?: Record<string, unknown>) => (await act(name, entryId, more)).body.error?.code;
  /** Who has the room, and whether they have been told. */
  const holders = async () => (await list()).filter(({ offer }) => offer).map(({ name, offer }) => [name, offer!.answerBy !== null]);
  const book = { ratePlanId: plan, adults: 1, totalKobo: VAT(5_500_000) * 2 };
  /** Does what the server's own clock would, at some time. */
  const tick = (now: number) => saveJobs(db, { id: currentEpoch(db), mark: () => {} }, () => {})("endHolds", now, (changed) =>
    endWhatIsOver({ db, now, today: workingDay(db, now), changed }));
  return { ...hotel, db, add, list, find, act, must, why, holders, book, tick };
}

test("a waiting guest from the first call to the booking", async () => {
  const { db, desk, night, deluxe, reserve, add, find, must, why, show, book, freeOf, roomIds } = await openWithList();
  const { bookingId } = await reserve({ roomTypeId: deluxe, arrival: night(1), nights: 2 });
  const ada = await add(ADA.name, { phone: ADA.phone, isVip: true, notes: "High floor" });
  assert.deepEqual([(await find(ada)).number, (await find(ada)).canOffer], ["WL-001", null]);
  assert.equal(await why("offerRoom", ada), "NO_ROOM_LEFT");
  await desk.do("reservations.noteWaitlistCall", { entryId: ada });
  assert.ok((await find(ada)).calledAt);
  assert.equal(await why("bookFromWaitlist", ada, book), "NO_OFFER");

  await desk.do("reservations.cancelBooking", { bookingId, reason: "Ill", keptKobo: 0 });
  assert.equal((await find(ada)).canOffer?.number, "201");
  const before = Date.now();
  const { answerBy, room } = await must("offerRoom", ada, { hours: 3 });
  assert.ok(room === "201" && answerBy >= before + 3 * HOUR && answerBy <= Date.now() + 3 * HOUR);
  assert.deepEqual(await freeOf(deluxe, 4), [1, 0, 0, 1], "the room is kept");
  assert.equal(await why("offerRoom", ada), "ALREADY_OFFERED", "the time can't be started again");

  assert.equal(await why("bookFromWaitlist", ada, { ...book, totalKobo: 1 }), "PRICE_CHANGED");
  assert.equal(await why("bookFromWaitlist", ada, { ...book, adults: 9 }), "TOO_MANY_GUESTS");
  assert.deepEqual(await freeOf(deluxe, 4), [1, 0, 0, 1], "a refused booking leaves the offer");
  const booked = await must("bookFromWaitlist", ada, { ...book, requests: "High floor", deposit: { amountKobo: 1_000_000, method: "cash" } });
  const booking = await show(booked.bookingId);
  assert.deepEqual([booking.guestName, booking.isVip, booking.source, booking.arrival, booking.departure, booking.rooms[0].roomId, booking.paidKobo],
    [ADA.name, true, "Referral", night(1), night(3), roomIds["201"], 1_000_000]);
  assert.deepEqual(["waitlist", "waitlist_offers", "offered_nights"].map((table) => countRows(db, table)), [0, 0, 0]);
  assert.deepEqual(await freeOf(deluxe, 4), [1, 0, 0, 1]);
});

test("nobody is told a time after the day they would arrive", async () => {
  const { add, must, night, tick, holders } = await openWithList();
  const { answerBy } = await must("offerRoom", await add("Ada"), { hours: 72 });
  assert.equal(answerBy, Date.parse(`${night(2)}T06:00:00+01:00`));
  tick(answerBy - 1);
  assert.equal((await holders()).length, 1);
  tick(answerBy);
  assert.deepEqual(await holders(), []);
});

test("two guests are never offered the same suite: the list is served in order, and stays that follow each other share it", async () => {
  const { add, list, must, why, night, desk, standard } = await openWithList();
  const [ada, bisi, chidi, dayo] = [await add("Ada"), await add("Bisi", { arrival: night(2), nights: 2 }), await add("Chidi", { arrival: night(3), nights: 1 }),
    await add("Dayo", { roomTypeId: standard })];
  const canOffer = async () => (await list()).filter((entry) => entry.canOffer).map(({ name }) => name);
  assert.deepEqual(await canOffer(), ["Ada", "Chidi", "Dayo"]);
  assert.equal(await why("offerRoom", bisi!), "NOT_THEIR_TURN");

  await desk.do("reservations.moveOnWaitlist", { entryId: bisi, beforeId: ada });
  assert.deepEqual((await list()).map(({ name }) => name), ["Bisi", "Ada", "Chidi", "Dayo"]);
  assert.deepEqual(await canOffer(), ["Bisi", "Dayo"]);
  await must("offerRoom", bisi!);
  assert.deepEqual([await why("offerRoom", ada!), await why("offerRoom", chidi!)], ["NO_ROOM_LEFT", "NO_ROOM_LEFT"]);
  await must("offerRoom", dayo!);
  await desk.do("reservations.moveOnWaitlist", { entryId: bisi, beforeId: null });
  assert.deepEqual((await list()).map(({ name }) => name), ["Ada", "Chidi", "Dayo", "Bisi"]);
});

test("two offers of one type are for two rooms, and nobody else is given either", async () => {
  const { owner, desk, add, must, why, today, standard, reserve, whyNot, roomIds } = await openWithList();
  const tonight = { roomTypeId: standard, arrival: today, nights: 1 };
  const [ada, bisi, chidi] = [await add("Ada", tonight), await add("Bisi", tonight), await add("Chidi", tonight)];
  await must("offerRoom", ada!);
  // One room is still free, so only the offer itself protects the other.
  assert.match((await owner.send("property.removeRoom", { roomId: roomIds["101"] })).body.error.message, /^Room 101 is offered/);
  assert.equal((await whyNot({ rooms: [{ roomId: roomIds["101"], from: today }] })).code, "ROOM_TAKEN");
  const { room } = await must("offerRoom", bisi!);
  assert.equal(room, "102");
  assert.equal(await why("offerRoom", chidi!), "NO_ROOM_LEFT");
  await must("endOffer", bisi!, { why: "withdrawn" });
  await reserve();
  const [{ freeRooms }] = (await desk.read(`reservations/toAssign?from=${today}`)).body.items;
  assert.deepEqual(freeRooms.map(({ number }: any) => number), ["102"]);
});

test("a declined offer goes to one more guest, who keeps the room until someone tells them; each has one turn", async () => {
  const { db, add, find, must, why, holders, night, deluxe, freeOf, tick } = await openWithList();
  const ada = await add("Ada");
  await add("Later", { arrival: night(9) });
  const [bisi, chidi] = [await add("Bisi", { arrival: night(2), nights: 1 }), await add("Chidi")];
  await must("offerRoom", ada);
  await must("endOffer", ada, { why: "declined" });
  assert.deepEqual(await holders(), [["Bisi", false]], "not Later, who can't use these nights");
  assert.equal((await find(ada)).lastOffer, "declined");
  tick(Date.now() + 5 * HOUR);
  assert.deepEqual(await holders(), [["Bisi", false]], "nobody loses a turn they never heard of");

  await must("offerRoom", bisi);
  assert.deepEqual(await holders(), [["Bisi", true]]);
  await must("endOffer", bisi, { why: "no answer" });
  assert.deepEqual(await holders(), [["Chidi", false]]);
  await must("endOffer", chidi, { why: "declined" });
  assert.deepEqual(await holders(), [], "everybody had a turn, so the room is on sale");
  assert.deepEqual(await freeOf(deluxe, 3), [1, 1, 1]);
  assert.equal(countRows(db, "waitlist_offers"), 3);

  // Those who said no can be asked again, after a newcomer.
  assert.equal((await find(ada)).canOffer?.number, "201");
  const dayo = await add("Dayo");
  assert.deepEqual([(await find(ada)).canOffer, (await find(dayo)).canOffer?.number], [null, "201"]);
  assert.equal(await why("offerRoom", ada), "NOT_THEIR_TURN");
  // Other nights are another wish.
  const wish = { name: "Chidi", phone: "0805 000 1111", roomTypeId: deluxe, arrival: night(1), nights: 1, source: "Phone" };
  await must("changeWaitlistEntry", chidi, wish);
  assert.equal((await find(chidi)).lastOffer, null);
  await must("changeWaitlistEntry", chidi, { ...wish, nights: 2 });
  assert.equal((await find(chidi)).lastOffer, "declined", "going back to the first nights does not win a second turn");
  // Taking it back is not a no, and does not pass it on.
  await must("offerRoom", dayo);
  await must("endOffer", dayo, { why: "withdrawn" });
  assert.deepEqual([await holders(), (await find(dayo)).lastOffer], [[], null]);
  assert.equal(await why("endOffer", dayo, { why: "declined" }), "NO_OFFER");
});

test("an offer that runs out goes to the next guest once, however long the server was off", async () => {
  const { db, add, find, must, holders, tick, server } = await openWithList();
  const [ada] = [await add("Ada"), await add("Bisi"), await add("Chidi")];
  const { answerBy } = await must("offerRoom", ada!);
  tick(answerBy - 1);
  assert.deepEqual(await holders(), [["Ada", true]]);
  // Nobody at the desk, and the server was off for hours after the end.
  tick(answerBy + 9 * HOUR);
  assert.deepEqual(await holders(), [["Bisi", false]]);
  for (const hours of [10, 11, 12]) tick(answerBy + hours * HOUR);
  assert.deepEqual(await holders(), [["Bisi", false]]);
  assert.equal(countRows(db, "waitlist_offers"), 2);
  assert.equal((await find(ada!)).lastOffer, "ran out");
  const line = server.db.prepare("SELECT command, person_id FROM audit_log WHERE command LIKE 'job.%' LIMIT 1").get();
  assert.deepEqual(line, { command: "job.endHolds", person_id: null });
});

test("the server does what came due while it was off, as soon as it starts", async () => {
  const { server, desk, db, add, must, standard, plan, night } = await openWithList();
  const [ada, bisi] = [await add("Ada"), await add("Bisi")];
  await must("offerRoom", ada!);
  await desk.do("reservations.holdGroup", {
    name: "G", arrival: night(2), nights: 1, ratePlanId: plan, cutoff: night(1), rooms: [{ roomTypeId: standard, rooms: 2 }], totalKobo: VAT(3_500_000) * 2,
  });
  // As if days had gone by.
  db.exec(`UPDATE waitlist_offers SET answer_by = 5; UPDATE groups SET cutoff = '${night(-1)}'; UPDATE jobs SET run_at = 5`);
  await server.stop();

  const { db: later } = await startTestServer(server.dataDir, quickParts);
  const isDone = () => later.prepare("SELECT count(*) FROM group_rooms WHERE released_at IS NULL").pluck().get() === 0;
  for (let i = 0; i < 100 && !isDone(); i++) await new Promise((resolve) => { setTimeout(resolve, 50); });
  assert.ok(isDone());
  assert.deepEqual(later.prepare("SELECT entry_id, answer_by FROM waitlist_offers WHERE ended_at IS NULL").all(), [{ entry_id: bisi, answer_by: null }]);
});

test("the screens hear of an offer that runs out while they are open", async () => {
  const { desk, db, add, must } = await openWithList();
  const [ada] = [await add("Ada"), await add("Bisi")];
  await must("offerRoom", ada!);
  const stream = await desk.listen();
  assert.equal((await stream.next())!.event, "reload");
  db.exec("UPDATE waitlist_offers SET answer_by = 5; UPDATE jobs SET run_at = 5");
  const heard = [await stream.next(), await stream.next()].map((message) => [message!.data.topic, message!.data.record]);
  assert.deepEqual(heard, [["nights", "waitlistEntry"], ["nights", "waitlistEntry"]]);
});

test("a room that nobody tells the guest about is on sale again after a day, and the guest keeps their turn", async () => {
  const { add, find, must, holders, tick, freeOf, deluxe, night } = await openWithList();
  const summer = { arrival: night(60), nights: 2 };
  const [ada, bisi] = [await add("Ada", summer), await add("Bisi", summer), await add("Chidi", summer)];
  await must("offerRoom", ada!);
  await must("endOffer", ada!, { why: "declined" });
  const { madeAt } = (await find(bisi!)).offer!;
  tick(madeAt + 24 * HOUR - 1);
  assert.deepEqual(await holders(), [["Bisi", false]]);
  tick(madeAt + 24 * HOUR);
  assert.deepEqual(await holders(), [], "nothing passes on while nobody is there");
  assert.deepEqual((await freeOf(deluxe, 62)).slice(60), [1, 1]);
  const { lastOffer, canOffer } = await find(bisi!);
  assert.deepEqual([lastOffer, canOffer?.number], [null, "201"]);

  // Once the guest is told, only the time they were given counts.
  const { answerBy } = await must("offerRoom", bisi!, { hours: 48 });
  tick(answerBy - 1);
  assert.deepEqual(await holders(), [["Bisi", true]]);
});

test("a room that is closed after it was offered can't be booked, and a new offer is for another", async () => {
  const { server, desk, add, find, must, act, today, standard, roomIds, show, book } = await openWithList();
  const ada = await add("Ada", { roomTypeId: standard, arrival: today, nights: 1 });
  assert.equal((await must("offerRoom", ada)).room, "101");
  addClosure(server.db, { roomId: roomIds["101"]!, from: today, until: null, reason: "Leak" }, { personId: "test", now: 0, today });
  const yes = { ...book, totalKobo: VAT(3_500_000) };
  const { body } = await act("bookFromWaitlist", ada, yes);
  assert.equal(body.error.code, "ROOM_CLOSED");
  assert.equal((await find(ada)).offer?.number, "101", "the refused booking changed nothing");

  await must("endOffer", ada, { why: "withdrawn" });
  assert.equal((await must("offerRoom", ada)).room, "102");
  const { bookingId } = await must("bookFromWaitlist", ada, yes);
  assert.equal((await show(bookingId)).rooms[0].number, "102");
  assert.equal((await desk.read("reservations/waitlist")).body.items.length, 0);
});

test("nights that pass end an offer, and a week later the entry is gone", async () => {
  const { db, add, must, holders, tick, list, night, deluxe, freeOf, today } = await openWithList();
  const at = (n: number) => Date.parse(`${night(n)}T06:00:00+01:00`);
  const ada = await add("Ada");
  await add("Too late");
  await add("Chidi", { arrival: night(2), nights: 2 });
  await must("offerRoom", ada, { hours: 72 });
  tick(at(2));
  assert.deepEqual(await holders(), [["Chidi", false]], "the nights left are still good for the next, who can still arrive");
  tick(at(3));
  assert.deepEqual(await holders(), []);
  tick(at(10));
  assert.equal((await list()).length, 3, "the first two left on night 3, so the week is not over");
  tick(at(11));
  assert.deepEqual((await list()).map(({ name }) => name), ["Chidi"]);
  assert.deepEqual([countRows(db, "waitlist"), countRows(db, "offered_nights")], [1, 0]);

  // Offers for tonight that nobody told end with the day, sooner than after 24 hours.
  const [bisi] = [await add("Bisi", { arrival: today, nights: 1 }), await add("Dayo", { arrival: today, nights: 1 })];
  await must("offerRoom", bisi!);
  await must("endOffer", bisi!, { why: "declined" });
  assert.deepEqual(await holders(), [["Dayo", false]]);
  tick(at(1));
  assert.deepEqual([await holders(), await freeOf(deluxe, 1)], [[], [1]]);
});

test("a group's rooms go on sale the day after the cut-off, once, and only those nobody took", async () => {
  const { db, desk, standard, plan, night, freeOf, tick } = await openWithList();
  const { groupId } = await desk.do("reservations.holdGroup", {
    name: "G", arrival: night(2), nights: 1, ratePlanId: plan, cutoff: night(1), rooms: [{ roomTypeId: standard, rooms: 2 }], totalKobo: VAT(3_500_000) * 2,
  });
  await desk.do("reservations.pickUpGroupRoom", {
    groupId, guest: ADA, roomTypeId: standard, arrival: night(2), nights: 1, adults: 1, source: "Phone", totalKobo: VAT(3_500_000),
  });
  tick(Date.parse(`${night(1)}T23:59:00+01:00`));
  assert.deepEqual(await freeOf(standard, 3), [2, 2, 0]);
  tick(Date.parse(`${night(2)}T06:00:00+01:00`));
  assert.deepEqual(await freeOf(standard, 3), [2, 2, 1]);
  const version = () => db.prepare("SELECT version FROM groups").pluck().get();
  assert.equal(version(), 2);
  tick(Date.parse(`${night(3)}T06:00:00+01:00`));
  assert.equal(version(), 2, "nothing is left to do");
});

test("an entry is changed by one desk at a time, and not to other nights while a room is kept for it", async () => {
  const { desk, add, find, must, why, night, deluxe, holders, standard } = await openWithList();
  const [ada, bisi] = [await add("Ada"), await add("Bisi")];
  const edit = { name: "Ada", phone: "0805 000 1111", roomTypeId: deluxe, arrival: night(1), nights: 2, source: "Phone" };
  await must("offerRoom", ada!);
  assert.equal(await why("changeWaitlistEntry", ada!, { ...edit, nights: 3 }), "HAS_OFFER");
  assert.equal(await why("changeWaitlistEntry", ada!, { ...edit, roomTypeId: standard }), "HAS_OFFER");
  await must("changeWaitlistEntry", ada!, { ...edit, phone: "0805 000 2222" });
  assert.deepEqual([(await find(ada!)).phone, (await holders()).length], ["0805 000 2222", 1]);
  const { status, body } = await desk.send("reservations.changeWaitlistEntry", { ...edit, entryId: ada, version: 1 });
  assert.deepEqual([status, body.error.code, body.error.details.current.phone], [409, "CHANGED", "0805 000 2222"]);
  assert.equal(await why("changeWaitlistEntry", bisi!, { ...edit, arrival: night(-1) }), "IN_THE_PAST");
  assert.equal(await why("changeWaitlistEntry", bisi!, { ...edit, phone: "" }), "INVALID_INPUT");

  // Someone with an offer gives up: the next guest gets it.
  await must("removeFromWaitlist", ada!);
  assert.deepEqual(await holders(), [["Bisi", false]]);
  assert.equal(await desk.refused("reservations.noteWaitlistCall", { entryId: ada }), "NO_SUCH_ENTRY");
});

test("no offer for a night that is closed, but one that was made is kept", async () => {
  const { owner, add, must, why, night, deluxe, book } = await openWithList();
  const rule = (isClosed: boolean, minNights: number) =>
    owner.do("property.setNightRules", { squares: [{ roomTypeId: deluxe, night: night(1) }], isClosed, minNights });
  const ada = await add("Ada");
  await rule(true, 1);
  assert.equal(await why("offerRoom", ada), "NOT_FOR_SALE");
  await rule(false, 3);
  assert.equal(await why("offerRoom", ada), "NOT_FOR_SALE");
  await rule(false, 1);
  await must("offerRoom", ada);
  await rule(true, 3);
  await must("bookFromWaitlist", ada, book);
});

test("a room that is offered, and a type someone waits for, are not taken off the hotel's list", async () => {
  const { owner, add, must, deluxe, roomIds } = await openWithList();
  const ada = await add("Ada");
  await must("offerRoom", ada);
  assert.equal(await owner.refused("property.removeRoom", { roomId: roomIds["201"] }), "IN_USE");
  await must("endOffer", ada, { why: "withdrawn" });
  await owner.do("property.removeRoom", { roomId: roomIds["201"] });
  assert.equal(await owner.refused("property.removeRoomType", { roomTypeId: deluxe }), "IN_USE");
});

test("nothing about who is waiting reaches the audit log, central or the live events", async () => {
  const { db, add, must } = await openWithList();
  const ada = await add("Zainab Musa", { phone: "0809 777 8888", email: "zainab@mail.com", notes: "Quiet room" });
  await must("offerRoom", ada);
  await must("removeFromWaitlist", ada);
  const kept = ["audit_log", "events", "outbox"].map((table) => JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all())).join();
  for (const secret of ["Zainab", "0809 777", "zainab", "Quiet"]) assert.ok(!kept.includes(secret), secret);
});
