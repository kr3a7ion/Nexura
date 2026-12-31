import assert from "node:assert/strict";
import { test } from "vitest";
import type { Db } from "../src/kernel/db.ts";
import { addNights, nightsBetween } from "../src/kernel/nights.ts";
import { countNights } from "../src/kernel/roomCount.ts";
import { dropNights, endStay, giveRoom } from "../src/kernel/roomNights.ts";
import { addClosure } from "../src/modules/property/closures.ts";
import { addBookings, addRooms, contextOf, hold, newDatabase, Refused, TODAY } from "./smallHotel.ts";
import { tempDir } from "./tempDir.ts";

// ── The front end's rule, copied to measure against ───────────────────────────────────────────────
// From the front end's repository, src/app/mock/hotel.ts, nightOf, at commit 95fa7b8. Left out: groups,
// which come in Part 6b. Changed: a night is text, not a Date. Part 4c brings the front end into this
// repository, and this copy then goes.
interface MockHotel {
  ROOMS: { id: string; type: string }[];
  closures: { room: string; from: string; until: string }[];
  bookings: { id: string; type: string; checkin: string; checkout: string }[];
}
function nightOf(hotel: MockHotel, n: string, type: string) {
  const shut = hotel.closures.filter((c) => n >= c.from && n <= c.until).map((c) => c.room), rooms = hotel.ROOMS.filter((r) => r.type === type);
  const booked = hotel.bookings.filter((b) => b.type === type && b.checkin <= n && b.checkout > n).length;
  const toSell = rooms.filter((r) => !shut.includes(r.id)).length;
  return { total: rooms.length, toSell, booked, free: Math.max(0, toSell - booked) };
}
// ──────────────────────────────────────────────────────────────────────────────────────────────────

/** The same numbers every time, so that a failure can be repeated. */
function numbersFrom(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

const DAYS = 14;

/** Fills a hotel by chance, through the functions the server uses, and writes down the same for the front end's rule. */
function randomHotel(db: Db, seed: number): MockHotel {
  const below = numbersFrom(seed);
  const pick = <T>(list: readonly T[]) => list[below(list.length)]!;
  const desk = contextOf(db);
  const types = ["Standard", "Deluxe", "Suite"].slice(0, 1 + below(3));
  const rooms = types.map((type, i) => [type, Array.from({ length: 1 + below(5) }, (_, n) => `${i + 1}0${n + 1}`)] as const);
  addRooms(db, Object.fromEntries(rooms));
  const hotel: MockHotel = { ROOMS: rooms.flatMap(([type, ids]) => ids.map((id) => ({ id, type }))), closures: [], bookings: [] };
  const mayBeRefused = (run: () => void) => {
    try { run(); } catch (err) { if (!(err instanceof Refused)) throw err; }
  };

  for (let step = 0; step < 20; step++) {
    const action = below(10);
    const booking = pick(hotel.bookings);
    if (action < 6) {
      const room = below(2) ? pick(hotel.ROOMS) : null;
      const type = room?.type ?? pick(types), checkin = addNights(TODAY, below(DAYS - 1)), checkout = addNights(checkin, 1 + below(5));
      const nights = nightsBetween(checkin, checkout).map((night) => ({ night, rateKobo: 1, roomId: room?.id ?? null }));
      mayBeRefused(() => {
        hold(desk, { bookingId: `b${step}`, roomTypeId: type, nights });
        hotel.bookings.push({ id: `b${step}`, type, checkin, checkout });
      });
    } else if (action < 8) {
      const room = pick(hotel.ROOMS).id, from = addNights(TODAY, below(DAYS)), until = addNights(from, below(6));
      addClosure(db, { roomId: room, from, until, reason: "test" }, { personId: "test", now: 0, today: TODAY });
      hotel.closures.push({ room, from, until });
    } else if (booking && action === 8) {
      const room = pick(hotel.ROOMS);
      mayBeRefused(() => { giveRoom(desk, booking.id, room.id); booking.type = room.type; });
    } else if (booking) {
      // Leaves on the working day, or cancels. The front end then takes it off its lists.
      if (booking.checkin === TODAY) endStay(desk, booking.id, TODAY);
      else dropNights(db, booking.id, TODAY);
      hotel.bookings.splice(hotel.bookings.indexOf(booking), 1);
    }
  }
  return hotel;
}

test("in 500 random hotels the count is the front end's, or below zero where that says 0", () => {
  const db = newDatabase(tempDir());
  const began = performance.now();
  let compared = 0;
  let over = 0;
  for (let seed = 1; seed <= 500; seed++) {
    db.exec("BEGIN IMMEDIATE");
    const hotel = randomHotel(db, seed);
    for (const { night, roomTypeId, free, ...counts } of countNights(db, TODAY, DAYS + 8)) {
      const { free: expected, ...others } = nightOf(hotel, night, roomTypeId);
      const where = `hotel ${seed}, ${roomTypeId} on ${night}`;
      assert.deepEqual(counts, others, where);
      if (free < 0) over++;
      assert.equal(Math.max(0, free), expected, where);
      assert.equal(free, counts.toSell - counts.booked, where);
      compared++;
    }
    db.exec("ROLLBACK");
  }
  console.log(`compared ${compared} counts, ${over} of them below zero, in ${Math.round(performance.now() - began)} ms`);
  assert.ok(compared > 10_000 && over > 100, "there was enough to compare");
  db.close();
}, 30_000);

test("40 rooms over 365 nights are counted fast, also in a full hotel", () => {
  const db = newDatabase(tempDir());
  const types = ["Standard", "Deluxe", "Executive", "Suite"];
  addRooms(db, Object.fromEntries(types.map((type, i) => [type, Array.from({ length: 10 }, (_, n) => `${i + 1}${String(n + 1).padStart(2, "0")}`)])));
  addBookings(db, types.flatMap((_, i) => Array.from({ length: 10 }, (_, n) => n)
    .flatMap((n) => Array.from({ length: 122 }, (_, stay) => `${i + 1}${String(n + 1).padStart(2, "0")}-${stay}`))));
  db.exec(`
    WITH RECURSIVE n (i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 364)
    INSERT INTO room_nights SELECT r.id || '-' || (i / 3), date('${TODAY}', i || ' days'), r.room_type_id, r.id, 1, 1, 'planned' FROM rooms r, n;`);
  const times = Array.from({ length: 11 }, () => {
    const began = performance.now();
    const counts = countNights(db, TODAY, 365);
    assert.ok(counts.length === 1460 && counts.every(({ booked, free }) => booked === 10 && free === 0));
    return performance.now() - began;
  }).sort((a, b) => a - b);
  console.log(`14,600 nights counted in ${times[5]!.toFixed(1)} ms (the slowest of 11 took ${times[10]!.toFixed(1)} ms)`);
  // Far above what it takes, for a slow computer.
  assert.ok(times[5]! < 250);
  db.close();
});
