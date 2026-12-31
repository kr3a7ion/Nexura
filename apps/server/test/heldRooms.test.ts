import assert from "node:assert/strict";
import { test } from "vitest";
import { holdForOffer, releaseGroupRooms } from "../src/kernel/heldRooms.ts";
import { addNights } from "../src/kernel/nights.ts";
import { countNights } from "../src/kernel/roomCount.ts";
import { dropNights } from "../src/kernel/roomNights.ts";
import { addClosure } from "../src/modules/property/closures.ts";
import { addRooms, contextOf, hold, holdGroup, newDatabase, Refused, TODAY } from "./smallHotel.ts";
import { tempDir } from "./tempDir.ts";

const night = (n: number) => addNights(TODAY, n);

function openWithTen() {
  const db = newDatabase(tempDir());
  addRooms(db, { Deluxe: Array.from({ length: 10 }, (_, i) => String(301 + i)), Suite: ["501"] });
  const desk = contextOf(db);
  const count = (n = 0) => {
    const { booked, held, free } = countNights(db, night(n), 1)[0]!;
    return [booked, held, free];
  };
  const pickUp = (bookingId: string, nights = 1) => hold(desk, {
    bookingId, groupId: "g", roomTypeId: "Deluxe", nights: Array.from({ length: nights }, (_, i) => ({ night: night(i), rateKobo: 1, roomId: null })),
  });
  const refusal = (run: () => void) => {
    try { run(); } catch (err) { if (err instanceof Refused) return [err.code, err.message]; throw err; }
    return null;
  };
  return { db, desk, count, pickUp, refusal };
}

test("the table of section 4.6: hold 5 of 10, pick up 2, release, one cancels", () => {
  const { db, desk, count, pickUp } = openWithTen();
  holdGroup(desk, "g", "Deluxe", TODAY, 1, 5);
  assert.deepEqual(count(), [0, 5, 5]);
  pickUp("a");
  pickUp("b");
  assert.deepEqual(count(), [2, 3, 5]);
  assert.equal(releaseGroupRooms(db, "g", 1), true);
  assert.deepEqual(count(), [2, 0, 8]);
  dropNights(db, "a", TODAY);
  assert.deepEqual(count(), [1, 0, 9]);
  assert.equal(releaseGroupRooms(db, "g", 2), false, "a second release finds nothing");
  assert.equal(db.prepare("SELECT DISTINCT held FROM group_rooms").pluck().get(), 5, "what was promised stays on record");
  db.close();
});

test("before the release, a cancelled room goes back to the group; one guest too many is an ordinary sale", () => {
  const { db, desk, count, pickUp, refusal } = openWithTen();
  holdGroup(desk, "g", "Deluxe", TODAY, 1, 2);
  for (const guest of ["a", "b", "c"]) pickUp(guest);
  assert.deepEqual(count(), [3, 0, 7]);
  dropNights(db, "a", TODAY);
  assert.deepEqual(count(), [2, 0, 8]);
  dropNights(db, "b", TODAY);
  assert.deepEqual(count(), [1, 1, 8]);

  // Everyone else fills the hotel: the group can still take its own room, and no other.
  for (let i = 0; i < 8; i++) hold(desk, { bookingId: `other${i}`, roomTypeId: "Deluxe", nights: [{ night: TODAY, rateKobo: 1, roomId: null }] });
  assert.deepEqual(refusal(() => hold(desk, { bookingId: "late", roomTypeId: "Deluxe", nights: [{ night: TODAY, rateKobo: 1, roomId: null }] })),
    ["NO_ROOM_LEFT", "No Deluxe rooms are free on 24 June."]);
  pickUp("d");
  assert.deepEqual(count(), [10, 0, 0]);
  assert.equal(refusal(() => pickUp("e"))?.[0], "NO_ROOM_LEFT");
  db.close();
});

test("a guest who stays longer than the group takes a held room on its nights only", () => {
  const { db, desk, count, pickUp } = openWithTen();
  holdGroup(desk, "g", "Deluxe", TODAY, 2, 3);
  pickUp("a", 3);
  assert.deepEqual([count(0), count(1), count(2)], [[1, 2, 7], [1, 2, 7], [1, 0, 9]]);
  db.close();
});

test("rooms are not promised twice, and the refusal says how many there are", () => {
  const { db, desk, count, refusal } = openWithTen();
  addClosure(db, { roomId: "301", from: night(1), until: night(1), reason: "Paint" }, { personId: "test", now: 0, today: TODAY });
  holdGroup(desk, "g", "Deluxe", TODAY, 3, 6);
  assert.deepEqual(refusal(() => holdGroup(desk, "h", "Deluxe", TODAY, 2, 4)), ["NO_ROOM_LEFT", "Only 3 Deluxe rooms are free on 25 June."]);
  assert.deepEqual(count(1), [0, 6, 3], "nothing of the refused group stays");
  // The group's own rooms do not stand in its way.
  holdGroup(desk, "g", "Deluxe", TODAY, 2, 9);
  assert.deepEqual([count(0), count(1), count(2)], [[0, 9, 1], [0, 9, 0], [0, 0, 10]]);
  // A closed room that leaves the type short does not stop the group from asking for fewer.
  addClosure(db, { roomId: "302", from: TODAY, until: night(4), reason: "Leak" }, { personId: "test", now: 0, today: TODAY });
  assert.deepEqual(count(1), [0, 9, -1]);
  holdGroup(desk, "g", "Deluxe", TODAY, 2, 8);
  assert.deepEqual(count(1), [0, 8, 0]);
  db.close();
});

test("a room offered to a waiting guest is kept from everybody else, by the count, the room and the database", () => {
  const { db, desk, refusal } = openWithTen();
  hold(desk, { bookingId: "x", roomTypeId: "Deluxe", nights: [{ night: TODAY, rateKobo: 1, roomId: null }] });
  db.exec(`
    INSERT INTO waitlist (id, number, name, phone, email, is_vip, room_type_id, arrival, departure, source, notes, position, created_at, created_by, updated_at)
    VALUES ('w', 'w', 'W', '', '', 0, 'Suite', '${TODAY}', '${night(2)}', 'Phone', '', 1, 0, 'test', 0), ('v', 'v', 'V', '', '', 0, 'Suite', '${TODAY}', '${night(2)}', 'Phone', '', 2, 0, 'test', 0);
    INSERT INTO waitlist_offers (id, entry_id, room_id, arrival, departure, made_at) VALUES ('o', 'w', '501', '${TODAY}', '${night(2)}', 0), ('p', 'v', '501', '${TODAY}', '${night(2)}', 0);`);
  holdForOffer(desk, "o", "501", [TODAY, night(1)]);
  assert.deepEqual(countNights(db, TODAY, 1)[1], { night: TODAY, roomTypeId: "Suite", total: 1, toSell: 1, booked: 0, held: 1, free: 0 });
  for (const roomId of ["501", null]) {
    const code = refusal(() => hold(desk, { bookingId: "y", roomTypeId: "Suite", nights: [{ night: night(1), rateKobo: 1, roomId }] }))?.[0];
    assert.equal(code, roomId ? "ROOM_TAKEN" : "NO_ROOM_LEFT");
  }
  assert.equal(refusal(() => holdForOffer(desk, "p", "501", [night(1)]))?.[0], "ROOM_TAKEN");
  assert.throws(() => db.prepare("INSERT INTO offered_nights VALUES (?, '501', 'p')").run(night(1)), /UNIQUE/);
  assert.throws(() => db.prepare("INSERT INTO waitlist_offers (id, entry_id, room_id, arrival, departure, made_at) VALUES ('q', 'w', '501', 'a', 'b', 0)").run(), /UNIQUE/);
  db.close();
});
