// Desks that check guests in at the same moment.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "vitest";
import { openHotelKey } from "../src/kernel/hotelKey.ts";
import { workingDay } from "../src/kernel/businessDate.ts";
import { addNights } from "../src/kernel/nights.ts";
import { newDatabase } from "./newDatabase.ts";
import { addBookings, addRooms, contextOf, hold } from "./smallHotel.ts";
import { ID_CARD, openForStays } from "./stayHotel.ts";
import { tempDir } from "./tempDir.ts";
import { startDesk } from "./twoDesks.ts";

const ROUNDS = 50;

/** Two programs at one database. Every round each checks in a guest, and the first who was asked takes turns. */
async function openTwoDesks() {
  const dataDir = tempDir();
  const db = newDatabase(dataDir);
  openHotelKey(db, dataDir);
  const today = workingDay(db, Date.now());
  const rooms = Array.from({ length: ROUNDS }, (_, n) => String(100 + n));
  addRooms(db, { Suite: [...rooms, ...rooms.map((room) => `9${room}`)] });
  const bookings = rooms.flatMap((room) => [`A${room}`, `B${room}`]);
  addBookings(db, bookings);
  db.transaction(() => {
    db.prepare("UPDATE hotel SET business_date = ?").run(today);
    db.exec("INSERT INTO room_type_prices VALUES ('Suite', '2000-01-01', 1000); INSERT INTO folios (id, number, booking_id, created_at) SELECT id, 'FO-' || id, id, 0 FROM bookings");
    db.prepare("UPDATE bookings SET arrival = ?, departure = ?").run(today, addNights(today, 1));
    for (const bookingId of bookings) hold(contextOf(db, today), { bookingId, roomTypeId: "Suite", nights: [{ night: today, rateKobo: 1000, roomId: null }] });
  })();
  const desks = ["A", "B"].map((name) => startDesk("runCommands.ts", path.join(dataDir, "hotel.db"), name));
  await Promise.all(desks.map(({ answer }) => answer()));
  const winners = new Set<number>();
  async function both(n: number, [first, second]: readonly [string, string]): Promise<string[]> {
    const form = (bookingId: string) => JSON.stringify({ name: "frontOffice.checkIn", input: {
      bookingId, version: 1, guest: { name: "Test", phone: "0803 123 4567" }, adults: 1, roomId: rooms[n], idCard: ID_CARD, signature: "paper",
      payments: [{ amountKobo: 1075, method: "cash" }], totalKobo: 1075,
    } });
    const answers = Promise.all(desks.map(({ answer }) => answer()));
    for (const i of n % 2 ? [0, 1] : [1, 0]) desks[i]!.tell(form([first, second][i]!));
    const said = (await answers).map((line) => JSON.parse(line).refused ?? "done");
    winners.add(said.indexOf("done"));
    return said.toSorted();
  }
  const count = (sql: string) => db.prepare(`SELECT count(*) FROM ${sql}`).pluck().get();
  return { db, rooms, both, winners, count };
}

test("of two programs that check in the same booking, one does and the other is told no, every time", async () => {
  const { db, rooms, both, winners, count } = await openTwoDesks();
  for (const [n, room] of rooms.entries()) assert.deepEqual(await both(n, [`A${room}`, `A${room}`]), ["NOT_ARRIVING", "done"], `round ${n}`);
  assert.deepEqual([...winners].sort(), [0, 1], "each of them won sometimes");
  for (const sql of ["bookings WHERE status = 'in house'", "payments", "documents", "guest_ids", "door_keys WHERE kind = 'code'"]) assert.equal(count(sql), ROUNDS, sql);
  db.close();
});

test("of two programs that check different guests into one room, one does and the other is told no, every time", async () => {
  const { db, rooms, both, winners, count } = await openTwoDesks();
  for (const [n, room] of rooms.entries()) assert.deepEqual(await both(n, [`A${room}`, `B${room}`]), ["ROOM_OCCUPIED", "done"], `round ${n}`);
  assert.deepEqual([...winners].sort(), [0, 1], "each of them won sometimes");
  for (const sql of ["bookings WHERE status = 'in house'", "payments", "documents", "guest_ids", "door_keys WHERE kind = 'code'"]) assert.equal(count(sql), ROUNDS, sql);
  assert.throws(() => db.prepare("UPDATE bookings SET status = 'in house', room_id = ?").run(rooms[0]), /UNIQUE/, "the database itself refuses two guests in one room");
  db.close();
});

test("twenty check-ins at once all succeed in rooms of their own, and twenty into one room give it to one", async () => {
  const { server, owner, front, standard, roomIds, run, form, arriving, see } = await openForStays();
  const rooms = Array.from({ length: 21 }, (_, n) => String(301 + n));
  await owner.do("property.addRooms", { roomTypeId: standard, numbers: rooms });
  for (const { id, number } of (await owner.read("property/rooms")).body.items) roomIds[number] = id;
  const input = { ...await form(), source: "Phone" };
  const reserve = () => run("reservations.createBooking", input).bookingId as string;
  const bookings = rooms.slice(1).map(reserve);
  const receipts = (await Promise.all(bookings.map((id, n) => front.do("frontOffice.checkIn", arriving(id, { room: rooms[n + 1]! }))))).map(({ receiptNumber }) => receiptNumber);
  assert.deepEqual(receipts.toSorted(), Array.from({ length: 20 }, (_, n) => `RCT-${String(n + 1).padStart(5, "0")}`));
  assert.deepEqual(new Set(bookings.map((id) => see(id).roomId)).size, 20);

  const more = Array.from({ length: 12 }, reserve);
  const answers = await Promise.all([...more, ...more.slice(0, 8)].map((id) => front.send("frontOffice.checkIn", arriving(id, { room: rooms[0]! }))));
  assert.equal(answers.filter(({ status }) => status === 200).length, 1);
  assert.equal(server.db.prepare("SELECT count(*) FROM bookings WHERE status = 'in house'").pluck().get(), 21);
  assert.equal(server.db.prepare("SELECT count(*) FROM payments").pluck().get(), 21, "nobody who was refused has paid");
});
