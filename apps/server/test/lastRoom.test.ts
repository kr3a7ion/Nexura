import assert from "node:assert/strict";
import path from "node:path";
import { test } from "vitest";
import { addNights } from "../src/kernel/nights.ts";
import { countNights } from "../src/kernel/roomCount.ts";
import { newDatabase } from "./newDatabase.ts";
import { addBookings, addRooms, TODAY } from "./smallHotel.ts";
import { tempDir } from "./tempDir.ts";
import { startDesk } from "./twoDesks.ts";

const NIGHTS = 100;

/** Two programs ask for the same room at the same moment, a hundred times. Each time exactly one must get it. */
async function race(fixture: string, dataDir: string) {
  const desks = ["A", "B"].map((name) => startDesk(fixture, path.join(dataDir, "hotel.db"), name));
  await Promise.all(desks.map(({ answer }) => answer()));
  const winners = new Set<number>();
  for (let n = 0; n < NIGHTS; n++) {
    const answers = Promise.all(desks.map(({ answer }) => answer()));
    // Whoever is asked first has a small lead, so they take turns.
    for (const desk of n % 2 ? desks : desks.toReversed()) desk.tell(addNights(TODAY, n));
    const said = await answers;
    winners.add(said.indexOf("won"));
    assert.deepEqual(said.toSorted(), ["NO_ROOM_LEFT", "won"], `night ${n}`);
  }
  assert.equal(winners.size, 2, "each of them won sometimes");
}

test("of two programs that take the last room at the same moment, exactly one gets it, a hundred times", async () => {
  const dataDir = tempDir();
  const db = newDatabase(dataDir);
  addRooms(db, { Suite: ["501"] });
  await race("takeLastRooms.ts", dataDir);
  assert.ok(countNights(db, TODAY, NIGHTS).every(({ booked, free }) => booked === 1 && free === 0));
  db.close();
});

test("of two programs that offer the last suite to two waiting guests, exactly one does, a hundred times", async () => {
  const dataDir = tempDir();
  const db = newDatabase(dataDir);
  addRooms(db, { Suite: ["501"] });
  addBookings(db, []);
  const wait = db.prepare(`
    INSERT INTO waitlist (id, number, name, phone, email, is_vip, room_type_id, arrival, departure, source, notes, position, created_at, created_by, updated_at)
    VALUES (@id, @id, 'W', '', '', 0, 'Suite', @from, @until, 'Phone', '', 1, 0, 'test', 0)`);
  db.transaction(() => {
    for (let n = 0; n < NIGHTS; n++) {
      for (const desk of ["A", "B"]) wait.run({ id: `${desk}-${addNights(TODAY, n)}`, from: addNights(TODAY, n), until: addNights(TODAY, n + 1) });
    }
  })();
  await race("offerLastRooms.ts", dataDir);
  assert.ok(countNights(db, TODAY, NIGHTS).every(({ held, free }) => held === 1 && free === 0));
  db.close();
});
