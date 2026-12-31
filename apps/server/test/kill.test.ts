import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { test } from "vitest";
import { openDatabase } from "../src/kernel/db.ts";
import { tempDir } from "./tempDir.ts";

const WRITER = path.join(import.meta.dirname, "fixtures", "writer.ts");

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
