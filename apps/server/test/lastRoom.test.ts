import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import readline from "node:readline";
import { onTestFinished, test } from "vitest";
import { addNights } from "../src/kernel/nights.ts";
import { countNights } from "../src/kernel/roomCount.ts";
import { addRooms, newDatabase, TODAY } from "./smallHotel.ts";
import { tempDir } from "./tempDir.ts";

const NIGHTS = 100;

/** A program that books, and says in its next line how that went. */
function startDesk(file: string, name: string) {
  const program = path.join(import.meta.dirname, "fixtures", "takeLastRooms.ts");
  const child = spawn(process.execPath, [program, file, name], { stdio: ["pipe", "pipe", "inherit"] });
  onTestFinished(() => { child.kill(); });
  const lines = readline.createInterface({ input: child.stdout });
  return { answer: async () => (await once(lines, "line"))[0] as string, take: (night: string) => child.stdin.write(`${night}\n`) };
}

test("of two programs that take the last room at the same moment, exactly one gets it, a hundred times", async () => {
  const dataDir = tempDir();
  const db = newDatabase(dataDir);
  addRooms(db, { Suite: ["501"] });
  const desks = ["A", "B"].map((name) => startDesk(path.join(dataDir, "hotel.db"), name));
  await Promise.all(desks.map(({ answer }) => answer()));
  const winners = new Set<number>();
  for (let n = 0; n < NIGHTS; n++) {
    const answers = Promise.all(desks.map(({ answer }) => answer()));
    // Whoever is asked first has a small lead, so they take turns.
    for (const desk of n % 2 ? desks : desks.toReversed()) desk.take(addNights(TODAY, n));
    const said = await answers;
    winners.add(said.indexOf("won"));
    assert.deepEqual(said.toSorted(), ["NO_ROOM_LEFT", "won"], `night ${n}`);
  }
  assert.equal(winners.size, 2, "each of them won sometimes");
  assert.ok(countNights(db, TODAY, NIGHTS).every(({ booked, free }) => booked === 1 && free === 0));
  db.close();
});
