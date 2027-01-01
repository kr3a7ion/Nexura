// The power goes while a hotel is being restored.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { EPOCH_HEADER, KEY_HEADER } from "@hms/contract/command";
import { test } from "vitest";
import { adopt, putInPlace } from "../src/kernel/dataFolder.ts";
import { openHotelKey } from "../src/kernel/hotelKey.ts";
import { withBackups } from "./backupHotel.ts";
import { Browser, openHotel, OWNER } from "./hotel.ts";
import { tempDir } from "./tempDir.ts";
import { quickParts } from "./testParts.ts";
import { countRows, startTestServer } from "./testServer.ts";

const DIE = path.join(import.meta.dirname, "fixtures", "dieWhileRestoring.ts");

/** Restores on a server that dies, and returns how many files it had named by then. */
async function restoreAndDie(dataDir: string, file: string, rescueCode: string, dieAt: number, when: string): Promise<number> {
  const child = spawn(process.execPath, [DIE, dataDir, String(dieAt), when], { stdio: ["ignore", "pipe", "inherit"] });
  try {
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    await once(child.stdout, "data");
    const url = `http://127.0.0.1:${output.split("\n")[0]}`;
    const start = async () => (await (await fetch(`${url}/v1/setup/start`)).json()) as any;
    const { epoch } = await start();
    const closed = once(child, "close");
    await fetch(`${url}/v1/commands/setup.restore`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: url, [KEY_HEADER]: "restore-1", [EPOCH_HEADER]: epoch },
      body: JSON.stringify({ file, rescueCode, by: "Bayo Cole" }),
    }).catch(() => {});
    if (dieAt > 0) await closed;
    else while (!(await start()).hasOwner) await new Promise((resolve) => setTimeout(resolve, 20));
    return output.split("renamed").length - 1;
  } finally {
    child.kill("SIGKILL");
  }
}

test("nothing of the empty database stays beside the restored one, where it would damage it", () => {
  const dataDir = tempDir();
  const folder = path.join(dataDir, "being-restored");
  fs.mkdirSync(folder);
  for (const name of ["hotel.db", "hotel.key"]) fs.writeFileSync(path.join(folder, name), "restored");
  for (const name of ["hotel.db", "hotel.key", "hotel.db-wal", "hotel.db-shm", "last-saved.mark"]) fs.writeFileSync(path.join(dataDir, name), "empty");
  adopt(dataDir);
  putInPlace(dataDir);
  const after = () => Object.fromEntries(fs.readdirSync(dataDir).map((name) => [name, fs.readFileSync(path.join(dataDir, name), "utf8")]));
  assert.deepEqual(after(), { "hotel.db": "restored", "hotel.key": "restored" });
  // At every later start there is nothing to do, and the log of the running hotel is left alone.
  fs.writeFileSync(path.join(dataDir, "hotel.db-wal"), "new");
  fs.mkdirSync(path.join(dataDir, "restored"));
  putInPlace(dataDir);
  assert.deepEqual(after(), { "hotel.db": "restored", "hotel.key": "restored", "hotel.db-wal": "new" });
});

test("killed at any step of a restore, the next start finds no hotel, or the whole one", async () => {
  const { first, rescueCode } = await withBackups(await openHotel());
  const steps = await restoreAndDie(tempDir(), first.file, rescueCode, 0, "never");
  assert.equal(steps, 4, "the key in its folder, the folder, and then the database and the key in their places");

  const found: string[] = [];
  for (let dieAt = 1; dieAt <= steps; dieAt++) {
    for (const when of ["before", "after"]) {
      const dataDir = tempDir();
      await restoreAndDie(dataDir, first.file, rescueCode, dieAt, when);
      const server = await startTestServer(dataDir, quickParts);
      const { db } = server;
      assert.equal(db.pragma("integrity_check", { simple: true }), "ok");
      const isThere = countRows(db, "staff") === 1;
      found.push(isThere ? "hotel" : "none");
      assert.equal(countRows(db, "restores"), isThere ? 1 : 0);
      openHotelKey(db, dataDir);
      assert.ok(!fs.existsSync(path.join(dataDir, "restored")));
      if (isThere) assert.equal((await new Browser(server).signIn(OWNER.username, OWNER.password)).status, 200);
      await server.stop();
    }
  }
  assert.deepEqual(found, ["none", "none", "none", "hotel", "hotel", "hotel", "hotel", "hotel"]);
}, 120_000);
