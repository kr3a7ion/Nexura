// The server dies while it closes a day, and two desks close one at the same moment.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import path from "node:path";
import { test } from "vitest";
import { openDatabase } from "../src/kernel/db.ts";
import { openHotelKey } from "../src/kernel/hotelKey.ts";
import { addNights } from "../src/kernel/nights.ts";
import { openForStays } from "./stayHotel.ts";
import { newDatabase } from "./newDatabase.ts";
import { addBookings, TODAY } from "./smallHotel.ts";
import { tempDir } from "./tempDir.ts";
import { startDesk } from "./twoDesks.ts";

const PROGRAM = path.join(import.meta.dirname, "fixtures", "dieWhileClosing.ts");
const DAYS = 30;

test("killed after any change while a day is closed: all of it is there, or nothing", async () => {
  const { server, ownerId, inHouse, run, roomIds, night } = await openForStays();
  await inHouse({ nights: 2 });
  await inHouse({ nights: 2, room: "102" });
  run("property.closeRoom", { roomId: roomIds["110"], from: night(0), until: null, reason: "No water" });
  const dir = tempDir();
  const copy = (name: string) => {
    const file = path.join(dir, name);
    server.db.prepare("VACUUM INTO ?").run(file);
    return file;
  };
  const closeIn = (file: string, dieAfter: number) => new Promise<{ killed: boolean; said: string }>((resolve) => {
    execFile(process.execPath, [PROGRAM, file, ownerId, night(0), String(dieAfter)], (err, stdout) => resolve({ killed: err !== null, said: stdout }));
  });
  const tables = server.db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").pluck().all() as string[];
  const contentOf = (file: string) => {
    const db = openDatabase(file);
    const content = tables.map((table) => db.prepare(`SELECT * FROM "${table}"`).raw().all());
    db.close();
    return JSON.stringify(content);
  };

  const before = contentOf(copy("before.db"));
  const whole = await closeIn(copy("whole.db"), 0);
  assert.deepEqual(whole.killed, false, whole.said);
  const writes = Number(whole.said);
  assert.ok(writes > 10, `${writes} changes`);
  // The first, the last and some between, all at once.
  const moments = Array.from({ length: 8 }, (_, i) => 1 + Math.round((i * (writes - 1)) / 7));
  await Promise.all(moments.map(async (moment) => {
    const file = copy(`${moment}.db`);
    assert.deepEqual(await closeIn(file, moment), { killed: true, said: "" });
    assert.equal(contentOf(file), before, `after change ${moment} of ${writes}`);
    assert.equal((await closeIn(file, 0)).killed, false, "and then it can be closed");
  }));
});

test("of two programs that close the same day, one does and the other is told no, every time", async () => {
  const dataDir = tempDir();
  const db = newDatabase(dataDir);
  addBookings(db, []);
  const first = addNights(TODAY, -365);
  db.prepare("UPDATE hotel SET business_date = ?, set_up_at = 1").run(first);
  openHotelKey(db, dataDir);
  const desks = ["A", "B"].map((name) => startDesk("runCommands.ts", path.join(dataDir, "hotel.db"), name));
  await Promise.all(desks.map(({ answer }) => answer()));
  for (let n = 0; n < DAYS; n++) {
    const answers = Promise.all(desks.map(({ answer }) => answer()));
    for (const i of n % 2 ? [0, 1] : [1, 0]) desks[i]!.tell(JSON.stringify({ name: "finance.closeDay", input: { day: addNights(first, n) } }));
    const said = (await answers).map((line) => JSON.parse(line)).map(({ refused, businessDate }) => refused ?? businessDate);
    assert.deepEqual(said.toSorted(), [addNights(first, n + 1), "ALREADY_CLOSED"], `day ${n}`);
  }
  assert.equal(db.prepare("SELECT count(*) FROM business_days").pluck().get(), DAYS);
  db.close();
});
