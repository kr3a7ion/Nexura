// Every case of section 4.6 that needs no group, by the rows it changes.
import assert from "node:assert/strict";
import { beforeEach, onTestFinished, test } from "vitest";
import type { Db } from "../src/kernel/db.ts";
import { addNights, nightsBetween } from "../src/kernel/nights.ts";
import { countNights } from "../src/kernel/roomCount.ts";
import { dropNights, endStay, giveRoom, hitsOf, swapRooms, type RoomContext } from "../src/kernel/roomNights.ts";
import { addClosure } from "../src/modules/property/closures.ts";
import { addBookings, addRooms, contextOf, hold, newDatabase, Refused, TODAY } from "./smallHotel.ts";
import { tempDir } from "./tempDir.ts";

/** Night 0 is the working day. */
const night = (n: number) => addNights(TODAY, n);
const dayOf = (text: string) => nightsBetween(TODAY, text).length;

let db: Db;
let desk: RoomContext;

beforeEach(() => {
  db = newDatabase(tempDir());
  onTestFinished(() => { db.close(); });
  addRooms(db, { Standard: ["101", "102"], Deluxe: ["201", "202", "203"] });
  desk = contextOf(db);
});

interface Booking {
  type?: string;
  room?: string | null;
  from?: number;
  nights?: number;
  rate?: number;
}

function book(bookingId: string, { type = "Deluxe", room = null, from = 0, nights = 1, rate = 5_500_000 }: Booking = {}, context = desk): void {
  const list = Array.from({ length: nights }, (_, i) => ({ night: night(from + i), rateKobo: rate, roomId: room }));
  hold(context, { bookingId, roomTypeId: type, nights: list });
}

/** Each night as "0 Deluxe 201 planned", with "free" when it holds no room. */
const rowsOf = (bookingId: string) => (db.prepare(`
  SELECT night, room_type_id, room_id, charge, occupies FROM room_nights WHERE booking_id = ? ORDER BY night`).raw().all(bookingId) as
  [string, string, string | null, string, 0 | 1][])
  .map(([on, type, room, charge, occupies]) => `${dayOf(on)} ${type} ${room ?? "-"} ${charge}${occupies ? "" : " free"}`);

const freeOn = (n: number, type = "Deluxe") => countNights(db, night(n), 1).find(({ roomTypeId }) => roomTypeId === type)!.free;
const deluxe = (from: number, until: number) => Array.from({ length: until - from }, (_, i) => freeOn(from + i));

/** Runs what must be refused, checks that nothing changed, and returns the refusal. */
function refusal(run: () => void): Refused {
  const all = () => db.prepare("SELECT * FROM room_nights ORDER BY booking_id, night").all();
  const before = all();
  let refused: unknown;
  try { run(); } catch (err) { refused = err; }
  assert.ok(refused instanceof Refused, String(refused));
  assert.deepEqual(all(), before, "nothing was changed");
  return refused;
}

test("a booking with no room yet: a row for each night, of the type booked", () => {
  book("A", { nights: 2 });
  book("B", { nights: 1 });
  assert.deepEqual(rowsOf("A"), ["0 Deluxe - planned", "1 Deluxe - planned"]);
  assert.deepEqual(deluxe(0, 3), [1, 2, 3], "the day of departure is not a night");
});

test("a booking with a room", () => {
  book("A", { room: "201", nights: 2 });
  assert.deepEqual(rowsOf("A"), ["0 Deluxe 201 planned", "1 Deluxe 201 planned"]);
  const { code, message, details } = refusal(() => book("B", { room: "201", from: 1 }));
  assert.deepEqual([code, message], ["ROOM_TAKEN", "Room 201 is taken on 25 June. Choose another room."]);
  assert.deepEqual(details.freeRooms.map(({ number }: { number: string }) => number), ["202", "203"]);
});

test("the unique index refuses one room twice, whatever the code does", () => {
  const add = db.prepare(`
    INSERT INTO room_nights (booking_id, night, room_type_id, room_id, rate_kobo, occupies, charge) VALUES (?, ?, 'Deluxe', ?, 1, ?, 'planned')`);
  addBookings(db, ["A", "B", "C", "D", "E", "F"]);
  add.run("A", night(0), "201", 1);
  assert.throws(() => add.run("B", night(0), "201", 1), /UNIQUE constraint failed: room_nights.room_id, room_nights.night/);
  add.run("C", night(0), "201", 0);
  add.run("D", night(1), "201", 1);
  add.run("E", night(0), null, 1);
  add.run("F", night(0), null, 1);
});

test("the type is full: bookings with no room count, and so does a walk-in that names a free room", () => {
  for (const id of ["A", "B"]) book(id, { type: "Standard", nights: 3 });
  const { code, message, details } = refusal(() => book("C", { type: "Standard", room: "101", from: 1, nights: 3 }));
  assert.deepEqual([code, message], ["NO_ROOM_LEFT", "No Standard rooms are free on 25 June, 26 June."]);
  assert.deepEqual(details, { roomTypeId: "Standard", nights: [night(1), night(2)] });
});

test("nobody arrives in the past, or later than the hotel takes bookings", () => {
  assert.equal(refusal(() => book("A", { from: -1 })).code, "IN_THE_PAST");
  assert.equal(refusal(() => book("A", { from: 364, nights: 2 })).code, "TOO_FAR_AHEAD");
  assert.equal(refusal(() => book("A", { room: "999" })).code, "NO_SUCH_ROOM");
  book("A", { from: 364 });
});

test("giving a room, also of another type", () => {
  book("A", { nights: 2 });
  giveRoom(desk, "A", "202");
  assert.deepEqual(rowsOf("A"), ["0 Deluxe 202 planned", "1 Deluxe 202 planned"]);
  giveRoom(desk, "A", "101");
  assert.deepEqual(rowsOf("A"), ["0 Standard 101 planned", "1 Standard 101 planned"]);
  assert.deepEqual([freeOn(0), freeOn(0, "Standard")], [3, 1]);

  book("B", { type: "Standard" });
  book("C");
  const full = refusal(() => giveRoom(desk, "C", "102"));
  assert.equal(full.code, "NO_ROOM_LEFT", "102 stands empty, but B needs it");
});

test("two bookings swap rooms of different types in a full hotel", () => {
  book("A", { room: "201", nights: 2 });
  book("B", { type: "Standard", room: "101", nights: 2 });
  book("C", { type: "Standard", nights: 2 });
  for (const id of ["D", "E"]) book(id, { nights: 2 });
  assert.deepEqual([freeOn(0), freeOn(0, "Standard")], [0, 0]);
  swapRooms(desk, "A", "B");
  assert.deepEqual([rowsOf("A")[0], rowsOf("B")[0]], ["0 Standard 101 planned", "0 Deluxe 201 planned"]);
  assert.equal(refusal(() => swapRooms(desk, "nobody", "A")).code, "NO_NIGHTS_LEFT");
});

test("a swap changes both, and refuses a room that a third booking has on another night", () => {
  book("A", { room: "201", nights: 3 });
  book("B", { room: "202", from: 1, nights: 1 });
  swapRooms(desk, "A", "B");
  assert.deepEqual(rowsOf("A"), ["0 Deluxe 202 planned", "1 Deluxe 202 planned", "2 Deluxe 202 planned"]);
  assert.deepEqual(rowsOf("B"), ["1 Deluxe 201 planned"]);

  book("C", { room: "201", from: 2 });
  assert.equal(refusal(() => swapRooms(desk, "A", "B")).code, "ROOM_TAKEN");
  book("D", { from: 1 });
  assert.equal(refusal(() => swapRooms(desk, "B", "D")).code, "NOT_ONE_ROOM");
});

test("moving during a stay: nights already slept keep their room, and all keep their rate", () => {
  book("A", { room: "201", nights: 3, rate: 100 });
  giveRoom(contextOf(db, night(1)), "A", "101");
  assert.deepEqual(rowsOf("A"), ["0 Deluxe 201 planned", "1 Standard 101 planned", "2 Standard 101 planned"]);
  assert.deepEqual(db.prepare("SELECT DISTINCT rate_kobo FROM room_nights").pluck().all(), [100]);
});

test("moving on the day of departure is refused: there is no night to move", () => {
  book("A", { room: "201" });
  const { code, message } = refusal(() => giveRoom(contextOf(db, night(1)), "A", "202"));
  assert.deepEqual([code, message], ["NO_NIGHTS_LEFT", "There are no nights left to change. Extend the stay first."]);
});

test("extending: new nights, a dropped night comes back at the new rate, and a taken room is a move", () => {
  book("A", { room: "201", nights: 3, rate: 100 });
  dropNights(db, "A", night(1));
  assert.deepEqual(rowsOf("A"), ["0 Deluxe 201 planned", "1 Deluxe 201 dropped free", "2 Deluxe 201 dropped free"]);
  book("A", { room: "201", from: 1, nights: 1, rate: 120 });
  assert.deepEqual(rowsOf("A"), ["0 Deluxe 201 planned", "1 Deluxe 201 planned", "2 Deluxe 201 dropped free"]);
  assert.equal(db.prepare("SELECT rate_kobo FROM room_nights WHERE night = ?").pluck().get(night(1)), 120);

  book("B", { room: "201", from: 2 });
  const { code, details } = refusal(() => book("A", { room: "201", from: 2 }));
  assert.equal(code, "ROOM_TAKEN");
  book("A", { room: details.freeRooms[0].roomId, from: 2 });
  assert.deepEqual(rowsOf("A").at(-1), "2 Deluxe 202 planned");
  assert.throws(() => book("A", { room: "203", from: 2 }), /already has the night/);
});

test("check-out on the due day puts what is owed on the bill, and a new guest takes the room that day", () => {
  book("A", { room: "201", nights: 2 });
  book("B", { room: "201", from: 2 });
  assert.deepEqual(endStay(contextOf(db, night(2)), "A", night(2)), { posted: [night(0), night(1)], dropped: [] });
  assert.deepEqual(rowsOf("A"), ["0 Deluxe 201 posted", "1 Deluxe 201 posted"]);
  assert.deepEqual(rowsOf("B"), ["2 Deluxe 201 planned"]);
});

test("check-out at 5 a.m.: the night just slept is owed, and on sale again", () => {
  book("A", { room: "201" });
  assert.deepEqual(endStay(desk, "A", night(1)), { posted: [night(0)], dropped: [] });
  assert.deepEqual(rowsOf("A"), ["0 Deluxe 201 posted free"]);
  book("B", { room: "201" });
});

test("day use: tonight is paid for, later nights are dropped, and the same room is sold again", () => {
  book("A", { room: "201", nights: 3 });
  assert.deepEqual(endStay(desk, "A", night(0)), { posted: [night(0)], dropped: [night(1), night(2)] });
  assert.deepEqual(rowsOf("A"), ["0 Deluxe 201 posted free", "1 Deluxe 201 dropped free", "2 Deluxe 201 dropped free"]);
  book("B", { room: "201", nights: 3 });
});

test("leaving early after a night: unused nights are dropped and on sale", () => {
  book("A", { room: "201", nights: 4 });
  assert.deepEqual(endStay(contextOf(db, night(2)), "A", night(2)), { posted: [night(0), night(1)], dropped: [night(2), night(3)] });
  assert.deepEqual(rowsOf("A").slice(1), ["1 Deluxe 201 posted", "2 Deluxe 201 dropped free", "3 Deluxe 201 dropped free"]);
  assert.deepEqual(deluxe(2, 4), [3, 3]);
});

test("leaving early at 5 a.m. also frees the night just slept, which is still being sold", () => {
  book("A", { room: "201", nights: 3 });
  endStay(contextOf(db, night(1)), "A", night(2));
  assert.deepEqual(rowsOf("A"), ["0 Deluxe 201 posted", "1 Deluxe 201 posted free", "2 Deluxe 201 dropped free"]);
});

test("a night already on the bill is not posted twice", () => {
  book("A", { room: "201", nights: 2 });
  db.prepare("UPDATE room_nights SET charge = 'posted' WHERE night = ?").run(night(0));
  assert.deepEqual(endStay(contextOf(db, night(2)), "A", night(2)).posted, [night(1)]);
});

test("late check-out and overstaying change no row; the room is on sale, and once sold the stay can't grow in it", () => {
  book("A", { room: "201" });
  const tomorrow = contextOf(db, night(1));
  assert.equal(freeOn(1), 3);
  book("B", { room: "201", from: 1 }, tomorrow);
  assert.equal(refusal(() => book("A", { room: "201", from: 1 }, tomorrow)).code, "ROOM_TAKEN");
});

test("a cancelled or missed booking gives back every night not on the bill", () => {
  book("A", { room: "201", nights: 2 });
  assert.deepEqual(dropNights(db, "A", night(0)), [night(0), night(1)]);
  assert.deepEqual(rowsOf("A"), ["0 Deluxe 201 dropped free", "1 Deluxe 201 dropped free"]);
  book("B", { room: "201", nights: 2 });
});

test("closing a room keeps its bookings, names them, and may leave the type oversold", () => {
  book("A", { room: "201", nights: 3 });
  for (const id of ["B", "C"]) book(id, { nights: 3 });
  const closure = { roomId: "201", from: night(1), until: night(1), reason: "Leaking shower" };
  const id = addClosure(db, closure, { personId: "test", now: 0, today: TODAY });
  assert.deepEqual(hitsOf(db, id, TODAY), [
    { bookingId: "A", nights: [night(1)], hasRoom: true },
    { bookingId: "B", nights: [night(1)], hasRoom: false },
    { bookingId: "C", nights: [night(1)], hasRoom: false },
  ], "with no room left for one of them, B and C are named too");
  assert.deepEqual(deluxe(0, 3), [0, -1, 0], "one over");
  assert.equal(rowsOf("A").length, 3);

  // An oversold night stops new bookings, but not the changes that put it right.
  dropNights(db, "C", night(0));
  dropNights(db, "B", night(1));
  giveRoom(desk, "A", "202");
  assert.deepEqual(hitsOf(db, id, TODAY), []);
  const refused = refusal(() => book("D", { room: "201", from: 1 }));
  assert.deepEqual([refused.code, refused.message], ["ROOM_CLOSED", "Room 201 is closed on 25 June. Choose another room."]);
  assert.equal(refusal(() => giveRoom(desk, "A", "201")).code, "ROOM_CLOSED");
});

test("a closure names no booking without a room while there are rooms enough", () => {
  book("A", { nights: 2 });
  book("S", { type: "Standard", nights: 2 });
  const by = { personId: "test", now: 0, today: TODAY };
  assert.deepEqual(hitsOf(db, addClosure(db, { roomId: "201", from: night(0), until: null, reason: "Paint" }, by), TODAY), []);
  addClosure(db, { roomId: "202", from: night(0), until: null, reason: "Paint" }, by);
  const third = addClosure(db, { roomId: "203", from: night(1), until: null, reason: "Paint" }, by);
  assert.deepEqual(hitsOf(db, third, TODAY), [{ bookingId: "A", nights: [night(1)], hasRoom: false }]);
});

test("a guest moves within a type that is oversold", () => {
  book("A", { room: "201" });
  for (const id of ["B", "C"]) book(id);
  addClosure(db, { roomId: "201", from: night(0), until: null, reason: "No light" }, { personId: "test", now: 0, today: TODAY });
  assert.equal(freeOn(0), -1);
  giveRoom(desk, "A", "202");
  assert.equal(freeOn(0), -1);
});

test("no single room for the stay: the answer is the split with the fewest moves, and accepting it works", () => {
  book("X", { type: "Standard", room: "101", from: 0, nights: 1 });
  book("Y", { type: "Standard", room: "102", from: 2, nights: 2 });
  const { code, message, details } = refusal(() => book("A", { type: "Standard", nights: 4 }));
  assert.equal(code, "NO_SINGLE_ROOM");
  assert.deepEqual(details.split, [
    { roomId: "102", number: "102", from: night(0), until: night(2) },
    { roomId: "101", number: "101", from: night(2), until: night(4) },
  ]);
  assert.match(message, /102 from 24 June, 101 from 26 June/);

  const nights = details.split.flatMap(({ roomId, from, until }: { roomId: string; from: string; until: string }) =>
    nightsBetween(from, until).map((each) => ({ night: each, rateKobo: 1, roomId })));
  hold(desk, { bookingId: "A", roomTypeId: "Standard", nights });
  assert.deepEqual(rowsOf("A").map((row) => row.split(" ")[2]), ["102", "102", "101", "101"]);
});

test("a booking with no room grows only while one room can still take all of it", () => {
  // 101 is free tonight and 102 tomorrow.
  book("X", { type: "Standard", room: "102", from: 0 });
  book("A", { type: "Standard" });
  book("Y", { type: "Standard", room: "101", from: 1 });
  const { code, details } = refusal(() => book("A", { type: "Standard", from: 1 }));
  assert.equal(code, "NO_SINGLE_ROOM");
  assert.deepEqual(details.split.map(({ number }: { number: string }) => number), ["101", "102"]);

  // The guest agrees to move: first the nights held, then the new one.
  giveRoom(desk, "A", "101");
  assert.throws(() => book("A", { type: "Standard", from: 1 }), /some nights with a room and some without/);
  book("A", { room: "102", from: 1 });
  assert.deepEqual(rowsOf("A"), ["0 Standard 101 planned", "1 Standard 102 planned"]);
  book("B", { type: "Deluxe" });
  book("B", { type: "Deluxe", from: 1 });
});

test("nights of a room type that is gone, or never was, are refused", () => {
  addRooms(db, { Studio: [] });
  db.exec("UPDATE room_types SET removed_at = 1 WHERE id = 'Studio'");
  assert.equal(refusal(() => book("A", { type: "Studio" })).code, "NO_SUCH_ROOM_TYPE");
  assert.equal(refusal(() => book("A", { type: "nothing" })).code, "NO_SUCH_ROOM_TYPE");
});

test("neither a split nor the list of free rooms offers a closed room", () => {
  const by = { personId: "test", now: 0, today: TODAY };
  addClosure(db, { roomId: "101", from: night(1), until: night(1), reason: "Paint" }, by);
  addClosure(db, { roomId: "102", from: night(0), until: night(0), reason: "Paint" }, by);
  const { details } = refusal(() => book("A", { type: "Standard", nights: 2 }));
  assert.deepEqual(details.split.map(({ number }: { number: string }) => number), ["101", "102"]);
  assert.deepEqual(refusal(() => book("A", { room: "101", from: 1 })).details.freeRooms.map(({ number }: { number: string }) => number), ["102"]);
});

test("the split always takes the room that stays free longest", () => {
  // 201 is free on nights 0 and 1, 202 on 0 to 3, 203 on 3 to 5. Two moves would do, but one is enough.
  book("X", { room: "201", from: 2, nights: 4 });
  book("Y", { room: "202", from: 4, nights: 2 });
  book("Z", { room: "203", from: 0, nights: 3 });
  const { details } = refusal(() => book("A", { nights: 6 }));
  assert.deepEqual(details.split.map(({ number }: { number: string }) => number), ["202", "203"]);
});
