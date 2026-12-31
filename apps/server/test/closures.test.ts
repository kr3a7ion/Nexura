import assert from "node:assert/strict";
import { test } from "vitest";
import { addNights } from "../src/kernel/nights.ts";
import { countNights } from "../src/kernel/roomCount.ts";
import { addClosure, extendClosures } from "../src/modules/property/closures.ts";
import { createParts } from "../src/parts.ts";
import { openWithRooms } from "./propertyHotel.ts";
import { addRooms, newDatabase, TODAY } from "./smallHotel.ts";
import { tempDir } from "./tempDir.ts";

test("closing a room names the bookings it hits; it opens again only when every closure on it has ended", async () => {
  const { owner, standard, roomIds, book, night, freeOf, server } = await openWithRooms();
  book("A", standard, 1, 3, roomIds["101"]);
  const close = (input: object) => owner.send("property.closeRoom", { roomId: roomIds["101"], from: night(0), until: null, reason: "Leaking shower", ...input });
  const { closureId, hits } = (await close({ until: night(2) })).body;
  assert.deepEqual(hits, [{ bookingId: "A", nights: [night(1), night(2)], hasRoom: true }]);
  assert.deepEqual(await freeOf(standard, 5), [1, 0, 0, 1, 2]);

  const second = (await close({ from: night(1), reason: "Rewiring" })).body.closureId;
  assert.deepEqual(await freeOf(standard, 5), [1, 0, 0, 0, 1], "two closures of one room count once");
  const listed = (await owner.read("property/closures")).body.items;
  assert.deepEqual(listed.map(({ reason, until, hits }: any) => [reason, until, hits[0].nights.length]), [["Leaking shower", night(2), 2], ["Rewiring", null, 3]]);

  assert.deepEqual(await owner.do("property.reopenRoom", { closureId: second }), { isOpen: false });
  assert.deepEqual(await owner.do("property.reopenRoom", { closureId }), { isOpen: true });
  assert.equal(await owner.refused("property.reopenRoom", { closureId }), "NO_SUCH_CLOSURE");
  assert.deepEqual(await freeOf(standard, 5), [2, 1, 1, 1, 2]);

  const code = async (input: object) => (await close(input)).body.error.code;
  assert.equal(await code({ from: night(-1) }), "IN_THE_PAST");
  assert.equal(await code({ from: night(2), until: night(1) }), "WRONG_ORDER");
  assert.equal(await code({ until: night(365) }), "TOO_FAR_AHEAD");
  assert.equal(await code({ roomId: "nothing" }), "NO_SUCH_ROOM");
  assert.equal(await code({ reason: " " }), "INVALID_INPUT");
  assert.equal(server.db.prepare("SELECT count(*) FROM closed_nights WHERE night >= ?").pluck().get(night(0)), 0);
});

/** 07:00 in Lagos, some days after the working day of these tests. */
const morning = (day: number) => Date.parse(`${addNights(TODAY, day)}T06:00Z`);

test("each day a job closes one more night for a room that waits to be fixed, also after days without power", async () => {
  assert.ok(createParts().jobs["extendClosures"], "the server runs it");
  const db = newDatabase(tempDir());
  addRooms(db, { Standard: ["101", "102", "103"] });
  const by = { personId: "test", now: 0, today: TODAY };
  const closed = (room: string) => db.prepare("SELECT max(night) FROM closed_nights WHERE room_id = ?").pluck().get(room);
  const last = (day: number) => addNights(TODAY, day + 364);
  addClosure(db, { roomId: "101", from: TODAY, until: null, reason: "Flood" }, by);
  addClosure(db, { roomId: "102", from: TODAY, until: addNights(TODAY, 2), reason: "Paint" }, by);
  const finished = addClosure(db, { roomId: "103", from: TODAY, until: null, reason: "Fixed" }, by);
  db.prepare("UPDATE room_closures SET reopened_at = 1 WHERE id = ?").run(finished);
  const run = (day: number) => extendClosures.run({}, { save: () => {}, db, now: morning(day) });

  assert.equal(closed("101"), last(0));
  await run(0);
  assert.equal(closed("101"), last(0), "nothing to add yet");
  await run(1);
  await run(1);
  assert.equal(closed("101"), last(1));
  assert.equal(closed("102"), addNights(TODAY, 2), "not over yet");
  await run(9);
  assert.equal(closed("101"), last(9));
  assert.equal(closed("102"), last(9), "a room stays closed after its last night, until someone reopens it");
  assert.equal(closed("103"), last(0));
  assert.ok(countNights(db, TODAY, 370).every(({ toSell }, n) => toSell === (n < 365 ? 0 : 1)));
  db.close();
});

test("the job runs an hour ahead, so a room is not on sale in the first hour of a new day", async () => {
  const db = newDatabase(tempDir());
  addRooms(db, { Standard: ["101"] });
  addClosure(db, { roomId: "101", from: TODAY, until: TODAY, reason: "Paint" }, { personId: "test", now: 0, today: TODAY });
  const at = (time: string) => extendClosures.run({}, { save: () => {}, db, now: Date.parse(`${addNights(TODAY, 1)}T${time}Z`) });
  const tomorrow = () => countNights(db, addNights(TODAY, 1), 1)[0]!.toSell;
  await at("03:59");
  assert.equal(tomorrow(), 1);
  await at("04:00");
  assert.equal(tomorrow(), 0);
  db.close();
});
