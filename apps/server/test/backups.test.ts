import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { createLog } from "../src/kernel/log.ts";
import { calendarDay } from "../src/kernel/businessDate.ts";
import { newKey } from "../src/kernel/sealing.ts";
import { DamagedBackup, openBackup, readHead } from "../src/modules/backups/backupFile.ts";
import { failureOf } from "../src/modules/backups/backUp.ts";
import { toKeep } from "../src/modules/backups/keep.ts";
import { lockKey, unlockKey } from "../src/modules/backups/rescueCode.ts";
import { totalsOf } from "../src/modules/backups/totals.ts";
import { admit, isThisComputer } from "../src/runner/access.ts";
import { Secret } from "@hms/contract/secret";
import { test, vi } from "vitest";
import { emptyServer, withBackups } from "./backupHotel.ts";
import { Browser, openHotel, OWNER } from "./hotel.ts";
import { at, ID_CARD, openForStays } from "./stayHotel.ts";
import { tempDir } from "./tempDir.ts";
import { quickParts } from "./testParts.ts";
import { startTestServer } from "./testServer.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

test("no backup is made before there is a code and a folder, and everyone who looks after them is told", async () => {
  const { owner, hire } = await openHotel();
  const { desk: it } = await hire("IT");
  const { desk: front } = await hire("FD");
  const problem = async () => (await it.read("it/backups")).body.problem;
  assert.equal(await problem(), "NO_CODE");
  assert.equal(await it.refused("it.backUpNow"), "NOT_READY");
  const { rescueCode } = await owner.do("it.makeRescueCode", { password: OWNER.password });
  assert.equal(await problem(), "NO_CODE", "it is not typed back");
  await owner.do("it.confirmRescueCode", { rescueCode });
  assert.equal(await problem(), "NO_FOLDER");
  assert.equal(await it.refused("it.backUpNow"), "NOT_READY");
  await it.do("it.setBackupFolder", { folder: tempDir() });
  await vi.waitFor(async () => assert.equal((await it.read("it/backups")).body.items.length, 1), { timeout: 10_000 });
  assert.equal(await problem(), "SAME_DISK", "the temporary folder is on the disk of the hotel");
  assert.equal(await front.refused("it.backUpNow"), "NOT_ALLOWED");
  assert.equal((await front.read("it/backups")).status, 403);
});

test("only the owner makes a rescue code, with their password, and it is kept nowhere", async () => {
  const logDir = tempDir();
  const { log, close } = createLog({ dir: logDir, level: "debug" });
  const dataDir = tempDir();
  const server = await startTestServer(dataDir, quickParts, log);
  const owner = new Browser(server);
  await owner.do("setup.createOwner", OWNER);
  const { temporaryPassword } = await owner.do("people.createUser", { name: "Second Manager", username: "second", role: "MGT" });
  const second = new Browser(server);
  await second.signIn("second", temporaryPassword);
  await second.do("people.changePassword", { current: temporaryPassword, next: "6long-enough" });
  assert.equal(await second.refused("it.makeRescueCode", { password: "6long-enough" }), "NOT_OWNER");
  assert.equal(await second.refused("it.confirmRescueCode", { rescueCode: "7K2M-QX9P-4RTB" }), "NOT_OWNER");
  assert.equal(await owner.refused("it.makeRescueCode", { password: "wrong-one-1" }), "WRONG_PASSWORD");

  const { rescueCode } = await withBackups({ owner, server });
  assert.match(rescueCode, /^([A-Z2-9]{4}-){2}[A-Z2-9]{4}$/);
  await server.stop();
  close();
  for (const dir of [dataDir, logDir]) {
    for (const name of fs.readdirSync(dir, { recursive: true, encoding: "utf8" })) {
      const file = path.join(dir, name);
      if (!fs.statSync(file).isFile()) continue;
      const text = fs.readFileSync(file, "latin1");
      for (const code of [rescueCode, rescueCode.replaceAll("-", "")]) assert.ok(!text.includes(code), name);
    }
  }
});

test("a backup shows nothing of a guest, nor the hotel's key", async () => {
  const hotel = await openForStays();
  await hotel.inHouse();
  const { first } = await withBackups(hotel);
  const text = fs.readFileSync(first.file, "latin1");
  const key = fs.readFileSync(path.join(hotel.server.dataDir, "hotel.key"), "utf8");
  assert.match(text, /^hotel backup 1\n/);
  for (const secret of ["SQLite format", "Olu Ade", ID_CARD.number, key]) assert.ok(!text.includes(secret), secret);
  assert.ok(!fs.existsSync(path.join(hotel.server.dataDir, "backup-work")), "no open copy is left");
});

test("after a new code, the old one opens the older backups only, and the new one the newer", async () => {
  const { rescueCode: old, first, makeCode, backUp } = await withBackups(await openHotel());
  const now = await makeCode();
  const { file } = await backUp();
  const empty = await emptyServer();
  assert.equal(await empty.refused(first.file, now), "WRONG_CODE");
  assert.equal(await empty.refused(file, old), "WRONG_CODE");
  // Nor does the key that the old code finds in an old backup.
  const oldKey = await unlockKey(new Secret(old), readHead(first.file).locks.rescueCode);
  assert.throws(() => openBackup(file, oldKey!, path.join(tempDir(), "hotel.db")), DamagedBackup);
  await empty.becomes(first.file, old);
});

test("a new code is used only after the owner typed it back, so one that got lost harms nothing", async () => {
  const hotel = await openHotel();
  const { rescueCode: old, first, printCode, backUp, look } = await withBackups(hotel);
  const { owner } = hotel;
  assert.equal(await owner.refused("it.confirmRescueCode", { rescueCode: old }), "NONE_WAITING");
  const lost = await printCode();
  const { file } = await backUp();
  const { rescueCode: inUse, waitingCode } = await look();
  assert.ok(waitingCode.madeAt > inUse.madeAt);
  const empty = await emptyServer();
  assert.equal(await empty.refused(file, lost), "WRONG_CODE");

  const next = await printCode();
  assert.equal(await owner.refused("it.confirmRescueCode", { rescueCode: lost }), "WRONG_CODE");
  await owner.do("it.confirmRescueCode", { rescueCode: next });
  const after = await look();
  assert.deepEqual([after.rescueCode.madeAt > inUse.madeAt, after.waitingCode], [true, null]);

  // The backup says which paper to look for.
  const answer = await empty.restore(first.file, next);
  assert.equal(answer.body.error.details.codeMadeAt, inUse.madeAt);
  assert.match(answer.body.error.message, new RegExp(calendarDay(inUse.madeAt)));
  await empty.becomes(file, old);
});

test("a folder that is set while a backup is being made gets its own at once", async () => {
  const hotel = await openHotel();
  const { backUp, look } = await withBackups(hotel);
  const other = tempDir();
  const real = fs.statfsSync;
  let isSet: Promise<unknown> | undefined;
  // In the middle of one that someone asked for.
  const look2 = vi.spyOn(fs, "statfsSync").mockImplementation(((dir: string) => {
    isSet ??= hotel.owner.do("it.setBackupFolder", { folder: other });
    return real(dir);
  }) as never);
  hotel.server.db.prepare("INSERT INTO events (epoch, topic, record, record_id, version, at) VALUES ('', 'none', 'filler', hex(randomblob(20000000)), 1, ?)").run(Date.now());
  await backUp();
  await isSet;
  look2.mockRestore();
  await vi.waitFor(() => assert.equal(fs.readdirSync(other).filter((name) => name.endsWith(".hotelbackup")).length, 1), { timeout: 10_000 });
  assert.equal((await look()).folder, other);
});

test("a disk that is not there is seen at once, and when it is back the backups go on", async () => {
  const hotel = await openForStays();
  const { look, folder, backUp, first } = await withBackups(hotel);
  const away = `${folder}-away`;
  fs.renameSync(folder, away);
  const stream = await hotel.owner.listen();
  const failed = await backUp();
  assert.deepEqual([failed.failure, failed.bytes], ["FOLDER_MISSING", null]);
  assert.ok(!fs.existsSync(folder), "the server does not make a folder of its own in its place");
  const { problem, lastGoodAt } = await look();
  assert.deepEqual([problem, lastGoodAt], ["FOLDER_MISSING", first.at]);
  let heard = await stream.next();
  while (heard && heard.data?.topic !== "backups") heard = await stream.next();
  assert.equal(heard?.data.id, String(failed.id), "screens hear of it");
  fs.renameSync(away, folder);
  assert.equal((await backUp()).failure, null);
});

test("a backup comes by itself every quarter of an hour, and a late one is seen", async () => {
  const { server, owner } = await openForStays();
  const { look, first } = await withBackups({ owner, server });
  const { password, username } = OWNER;
  at(0, "15:16");
  await vi.waitFor(async () => assert.equal((await look()).items[0].by, null), { timeout: 10_000 });
  const [second] = (await look()).items;
  assert.ok(second.at > first.at && second.failure === null);
  // One that was made while the clock was a day ahead says nothing about now.
  const moveDate = (id: number, by: number) => server.db.prepare("UPDATE backups SET at = at + ? WHERE id = ?").run(by, id);
  moveDate(first.id, DAY);
  const { problem, lastGoodAt } = await look();
  assert.deepEqual([problem, lastGoodAt], ["SAME_DISK", second.at]);
  moveDate(second.id, DAY);
  assert.equal((await look()).problem, "LATE");
  moveDate(second.id, -DAY);
  server.db.prepare("UPDATE jobs SET run_at = run_at + ? WHERE kind = 'backUp'").run(DAY);
  at(0, "16:10");
  await owner.signIn(username, password);
  assert.equal((await look()).problem, "LATE");
});

test("the folder must be there, be open to the server, and not be the hotel's own", async () => {
  const { owner, server } = await openHotel();
  const why = (folder: string) => owner.refused("it.setBackupFolder", { folder });
  assert.equal(await why("backups"), "FOLDER_MISSING");
  assert.equal(await why(path.join(tempDir(), "none")), "FOLDER_MISSING");
  assert.equal(await why(server.dataDir), "NOT_THERE");
  const inside = path.join(server.dataDir, "backups");
  fs.mkdirSync(inside);
  assert.equal(await why(inside), "NOT_THERE");
});

test("a copy that does not hold the same as the records gets no name, and the last good one stays", async () => {
  const hotel = await openHotel();
  const { first, folder } = await withBackups(hotel);
  const { db } = hotel.server;
  const dir = tempDir();
  const backupKey = newKey();
  const about = {
    hotelName: "", madeAt: 1, codeMadeAt: 1, schemaVersion: 1, backupKey, keys: { hotelKey: newKey().toString("hex") },
    locks: { rescueCode: await lockKey(new Secret("7K2M-QX9P-4RTB"), backupKey) },
  };
  const encrypt = async (change: object) => {
    const copy = path.join(dir, "copy.db");
    await db.backup(copy);
    const totals = { ...totalsOf(db), ...change };
    const workerData = { copy, unfinished: path.join(folder, "x.unfinished"), file: path.join(folder, "x.hotelbackup"), about, totals };
    const [done] = await once(new Worker(new URL("../src/modules/backups/encryptCopy.ts", import.meta.url), { workerData }), "message");
    return done;
  };
  for (const change of [{ owedKobo: 1 }, { lastLine: { n: 1, hash: "" } }]) {
    assert.equal((await encrypt(change)).isBad, true);
    assert.ok(!fs.existsSync(path.join(folder, "x.hotelbackup")));
  }
  assert.ok((await encrypt({})).bytes > 0);
  assert.ok(fs.existsSync(first.file));
});

test("why it failed, in the words a screen knows", () => {
  assert.deepEqual(["ENOSPC", "SQLITE_FULL", "EROFS", "ENOENT", "EIO", undefined].map(failureOf),
    ["DISK_FULL", "SERVER_DISK_FULL", "FOLDER_CLOSED", "FOLDER_MISSING", "FAILED", "FAILED"]);
});

test("a server disk with too little room is left alone", async () => {
  const hotel = await openHotel();
  const { backUp } = await withBackups(hotel);
  const real = fs.statfsSync(hotel.server.dataDir);
  const look = vi.spyOn(fs, "statfsSync").mockReturnValue({ ...real, bavail: 1 } as never);
  assert.equal((await backUp()).failure, "SERVER_DISK_FULL");
  look.mockRestore();
});

test("it keeps a day of quarter-hours, thirty days and twelve months, and never counts days without a backup", () => {
  const start = Date.parse("2026-01-01T00:00:00Z");
  const times = Array.from({ length: 400 * 24 }, (_, hour) => start + hour * 60 * MINUTE);
  const last = times.at(-1)!;
  const keep = toKeep([...times, ...Array.from({ length: 96 }, (_, i) => last + (i + 1) * 15 * MINUTE)], last + 96 * 15 * MINUTE);
  assert.ok(keep.size > 96 + 30 && keep.size <= 96 + 30 + 12, String(keep.size));
  assert.ok(keep.has(last + 96 * 15 * MINUTE));
  assert.equal(new Set([...keep].map((time) => calendarDay(time).slice(0, 7))).size, 12);
  assert.deepEqual([...toKeep([start, last], last)].sort(), [start, last].sort(), "a year apart, and both are kept");
  const wrongClock = Array.from({ length: 200 }, (_, i) => last + 1000 * DAY + i * 15 * MINUTE);
  const fixed = toKeep([...wrongClock, ...times], last);
  assert.ok(fixed.has(last), "the one just made, after the clock was put right");
  for (const good of toKeep(times, last)) assert.ok(fixed.has(good), "wrong dates push out nothing");
  assert.ok(fixed.size < 300, "and they don't stay for ever");
});

test("old backups go, but not the files of another hotel or anything else", async () => {
  const hotel = await openForStays();
  const { folder, backUp, first, look } = await withBackups(hotel);
  const mark = /hotel-(\w{8})-/.exec(first.file)![1]!;
  const nameAt = (time: number, of = mark) => `hotel-${of}-${new Date(time).toISOString().replace(/[-:.]/g, "")}.hotelbackup`;
  const day = first.at - 40 * DAY;
  const wrongClock = Array.from({ length: 100 }, (_, i) => nameAt(first.at + 300 * DAY + i * MINUTE));
  const old = Array.from({ length: 100 }, (_, i) => nameAt(day + i * MINUTE));
  const others = [nameAt(day, "ffffffff"), "accounts.xlsx", `${old[0]}.txt`];
  for (const name of [...old, ...wrongClock, ...others]) fs.writeFileSync(path.join(folder, name), "x");
  const { file } = await backUp();
  const left = fs.readdirSync(folder);
  for (const name of others) assert.ok(left.includes(name), name);
  const mine = left.filter((name) => name.includes(mark) && name.endsWith(".hotelbackup"));
  assert.equal(mine.length, 96 + 96);
  for (const kept of [file, first.file]) assert.ok(mine.includes(path.basename(kept)));
  assert.equal((await look()).items.length, 2);
});

test("only this computer counts as the server computer", () => {
  for (const remoteAddress of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) assert.ok(isThisComputer({ remoteAddress }), remoteAddress);
  for (const remoteAddress of ["192.168.1.20", "::ffff:192.168.1.20", "10.127.0.1", "fe80::1", undefined]) assert.ok(!isThisComputer({ remoteAddress }));
  const asker = (isAtServer: boolean) => ({ identify: () => null, findTablet: () => null, isAtServer: () => isAtServer });
  assert.throws(() => admit(asker(false), "server computer"), { code: "ONLY_AT_SERVER" });
  assert.deepEqual(admit(asker(true), "server computer"), { person: null, tablet: null });
});
