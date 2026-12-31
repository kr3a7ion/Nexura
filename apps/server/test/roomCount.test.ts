import assert from "node:assert/strict";
import { test } from "vitest";
import type { Db } from "../src/kernel/db.ts";
import { addNights, nightsBetween } from "../src/kernel/nights.ts";
import { countNights } from "../src/kernel/roomCount.ts";
import { dropNights, endStay, giveRoom } from "../src/kernel/roomNights.ts";
import { addClosure } from "../src/modules/property/closures.ts";
import { releaseGroupRooms } from "../src/kernel/heldRooms.ts";
import { addBookings, addRooms, contextOf, hold, holdGroup, newDatabase, Refused, TODAY } from "./smallHotel.ts";
import { tempDir } from "./tempDir.ts";

// ── The front end's rule, copied to measure against ───────────────────────────────────────────────
// From the front end's repository, src/app/mock/hotel.ts, nightOf, and src/app/mock/groups.ts, heldOn, at commit
// ca424f5. Changed: a night is text, not a Date. Part 4c brings the front end into this
// repository, and this copy then goes.
interface MockHotel {
  ROOMS: { id: string; type: string }[];
  closures: { room: string; from: string; until: string }[];
  bookings: { id: string; type: string; checkin: string; checkout: string }[];
  GROUPS: { status: string; checkin: string; checkout: string; rooms: Record<string, number> }[];
}
const heldOn = (hotel: MockHotel, type: string, night: string) => hotel.GROUPS
  .filter(g => g.status !== "Departed" && g.checkin <= night && g.checkout > night && (g.rooms[type] ?? 0) > 0)
  .map(g => ({ rooms: g.rooms[type]! }));
function nightOf(hotel: MockHotel, n: string, type: string) {
  const shut = hotel.closures.filter((c) => n >= c.from && n <= c.until).map((c) => c.room), rooms = hotel.ROOMS.filter((r) => r.type === type);
  const booked = hotel.bookings.filter((b) => b.type === type && b.checkin <= n && b.checkout > n).length;
  const toSell = rooms.filter((r) => !shut.includes(r.id)).length;
  const held = heldOn(hotel, type, n).reduce((a, g) => a + g.rooms, 0);
  return { total: rooms.length, toSell, booked, held, free: Math.max(0, toSell - booked - held) };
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

/** A group, as this test keeps it: `guests` are those who took one of its rooms for the whole stay. */
interface Party {
  id: string;
  type: string;
  checkin: string;
  checkout: string;
  held: number;
  isReleased: boolean;
  guests: string[];
}

/**
 * The front end counts all of a group's rooms as held, taken or not, and knows no release. So a guest counts as an
 * ordinary booking there when the group holds nothing for them: they are one too many, or came after the release.
 */
function addToMock(hotel: MockHotel, { type, checkin, checkout, held, isReleased, guests }: Party): void {
  const kept = isReleased ? 0 : held;
  hotel.GROUPS.push({ status: "Tentative", checkin, checkout, rooms: { [type]: kept } });
  for (const id of guests.slice(kept)) hotel.bookings.push({ id, type, checkin, checkout });
}

/** Fills a hotel by chance, through the functions the server uses, and writes down the same for the front end's rule. */
function randomHotel(db: Db, seed: number): MockHotel {
  const below = numbersFrom(seed);
  const pick = <T>(list: readonly T[]) => list[below(list.length)]!;
  const desk = contextOf(db);
  const types = ["Standard", "Deluxe", "Suite"].slice(0, 1 + below(3));
  const rooms = types.map((type, i) => [type, Array.from({ length: 1 + below(5) }, (_, n) => `${i + 1}0${n + 1}`)] as const);
  addRooms(db, Object.fromEntries(rooms));
  const hotel: MockHotel = { ROOMS: rooms.flatMap(([type, ids]) => ids.map((id) => ({ id, type }))), closures: [], bookings: [], GROUPS: [] };
  const parties: Party[] = [];
  const mayBeRefused = (run: () => void) => {
    try { run(); } catch (err) { if (!(err instanceof Refused)) throw err; }
  };

  for (let step = 0; step < 26; step++) {
    const action = below(15);
    const booking = pick(hotel.bookings);
    const party = pick(parties);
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
    } else if (action === 9 && booking) {
      // Leaves on the working day, or cancels. The front end then takes it off its lists.
      if (booking.checkin === TODAY) endStay(desk, booking.id, TODAY);
      else dropNights(db, booking.id, TODAY);
      hotel.bookings.splice(hotel.bookings.indexOf(booking), 1);
    } else if (action === 10 || action === 11) {
      const type = pick(types), checkin = addNights(TODAY, below(DAYS - 1)), nights = 1 + below(4), held = 1 + below(3);
      mayBeRefused(() => {
        holdGroup(desk, `g${step}`, type, checkin, nights, held);
        parties.push({ id: `g${step}`, type, checkin, checkout: addNights(checkin, nights), held, isReleased: false, guests: [] });
      });
    } else if (party && action < 14) {
      // One of the group takes a room, or gives it back.
      if (party.guests.length > 0 && below(4) === 0) dropNights(db, party.guests.splice(below(party.guests.length), 1)[0]!, TODAY);
      else mayBeRefused(() => {
        const nights = nightsBetween(party.checkin, party.checkout).map((night) => ({ night, rateKobo: 1, roomId: null }));
        hold(desk, { bookingId: `b${step}`, groupId: party.id, roomTypeId: party.type, nights });
        party.guests.push(`b${step}`);
      });
    } else if (party && action === 14) {
      if (below(2)) party.isReleased = releaseGroupRooms(db, party.id, 1) || party.isReleased;
      else if (!party.isReleased) {
        const held = 1 + below(4);
        mayBeRefused(() => {
          holdGroup(desk, party.id, party.type, party.checkin, nightsBetween(party.checkin, party.checkout).length, held);
          party.held = held;
        });
      }
    }
  }
  for (const party of parties) addToMock(hotel, party);
  return hotel;
}

test("in 500 random hotels the count is the front end's, or below zero where that says 0", () => {
  const db = newDatabase(tempDir());
  const began = performance.now();
  let compared = 0;
  let over = 0;
  let withGroups = 0;
  for (let seed = 1; seed <= 500; seed++) {
    db.exec("BEGIN IMMEDIATE");
    const hotel = randomHotel(db, seed);
    for (const { night, roomTypeId, free, ...counts } of countNights(db, TODAY, DAYS + 8)) {
      const { free: expected, held, booked, ...others } = nightOf(hotel, night, roomTypeId);
      const where = `hotel ${seed}, ${roomTypeId} on ${night}`;
      assert.deepEqual({ total: counts.total, toSell: counts.toSell }, others, where);
      // The server says which of a group's rooms are taken; the front end does not.
      assert.equal(counts.booked + counts.held, booked + held, where);
      if (held > 0) withGroups++;
      if (free < 0) over++;
      assert.equal(Math.max(0, free), expected, where);
      assert.equal(free, counts.toSell - counts.booked - counts.held, where);
      compared++;
    }
    db.exec("ROLLBACK");
  }
  console.log(`compared ${compared} counts, ${over} of them below zero and ${withGroups} with a group, in ${Math.round(performance.now() - began)} ms`);
  assert.ok(compared > 10_000 && over > 100 && withGroups > 1_000, "there was enough to compare");
  db.close();
}, 60_000);

test("40 rooms over 365 nights are counted fast, also in a full hotel", () => {
  const db = newDatabase(tempDir());
  const types = ["Standard", "Deluxe", "Executive", "Suite"];
  addRooms(db, Object.fromEntries(types.map((type, i) => [type, Array.from({ length: 10 }, (_, n) => `${i + 1}${String(n + 1).padStart(2, "0")}`)])));
  addBookings(db, types.flatMap((_, i) => Array.from({ length: 10 }, (_, n) => n)
    .flatMap((n) => Array.from({ length: 122 }, (_, stay) => `${i + 1}${String(n + 1).padStart(2, "0")}-${stay}`))));
  db.exec(`
    WITH RECURSIVE n (i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 364)
    INSERT INTO room_nights (booking_id, night, room_type_id, room_id, rate_kobo, occupies, charge)
    SELECT r.id || '-' || (i / 3), date('${TODAY}', i || ' days'), r.room_type_id, r.id, 1, 1, 'planned' FROM rooms r, n;`);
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
