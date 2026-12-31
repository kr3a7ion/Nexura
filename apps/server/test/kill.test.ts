import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { onTestFinished, test } from "vitest";
import { openDatabase } from "../src/kernel/db.ts";
import { tempDir } from "./tempDir.ts";
import { countRows, currentEpoch, hotelRow, setName, startTestServer } from "./testServer.ts";

const WRITER = path.join(import.meta.dirname, "fixtures", "writer.ts");
const DIE_BEFORE_ANSWER = path.join(import.meta.dirname, "fixtures", "dieBeforeAnswer.ts");

/** Starts the writer, kills it at a random moment, and returns the last pair it said was saved. */
async function writeThenKill(file: string): Promise<number> {
  const child = spawn(process.execPath, [WRITER, file], { stdio: ["ignore", "pipe", "inherit"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  await once(child.stdout, "data");
  await new Promise((resolve) => setTimeout(resolve, 50 + Math.random() * 200));
  child.kill("SIGKILL");
  await once(child, "close");
  return Number(output.trim().split("\n").at(-1));
}

test("killing the process during writes loses nothing confirmed and leaves no half transaction", async () => {
  const file = path.join(tempDir(), "hotel.db");
  for (let round = 1; round <= 10; round++) {
    const confirmed = await writeThenKill(file);
    assert.ok(confirmed > 0);

    const db = openDatabase(file);
    assert.equal(db.pragma("integrity_check", { simple: true }), "ok");
    const saved = db.prepare("SELECT max(pair) FROM entries").pluck().get() as number;
    assert.ok(saved >= confirmed, `round ${round}: ${confirmed} was confirmed, ${saved} was saved`);
    const halves = db.prepare("SELECT pair FROM entries GROUP BY pair HAVING count(*) <> 2 OR sum(amount) <> 0").all();
    assert.deepEqual(halves, []);
    db.close();
  }
});

test("killed after saving and before answering: the same key gives the first answer, and one change", async () => {
  const dataDir = tempDir();
  const child = spawn(process.execPath, [DIE_BEFORE_ANSWER, dataDir], { stdio: ["ignore", "pipe", "inherit"] });
  onTestFinished(() => { child.kill("SIGKILL"); });
  const closed = once(child, "close");
  const [port] = await once(child.stdout, "data");

  const db = openDatabase(path.join(dataDir, "hotel.db"));
  const press = { key: "one-press", epoch: currentEpoch(db) };
  const dying = { url: `http://127.0.0.1:${String(port).trim()}`, dataDir, db, stop: async () => {} };
  await assert.rejects(setName(dying, 1, "Palm Court", press));
  await closed;
  db.close();

  const server = await startTestServer(dataDir);
  assert.deepEqual(hotelRow(server.db), { name: "Palm Court", version: 2 }, "it was saved");
  assert.deepEqual(await setName(server, 1, "Palm Court", press), { status: 200, body: { version: 2 } });
  assert.deepEqual(hotelRow(server.db), { name: "Palm Court", version: 2 });
  assert.equal(countRows(server.db, "events"), 1);
});
