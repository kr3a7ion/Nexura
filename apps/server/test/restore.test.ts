// A hotel that is lost with its computer, and comes back on another one from a backup file and the rescue code.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { EPOCH_HEADER } from "@hms/contract/command";
import { pino } from "pino";
import { test, vi } from "vitest";
import { openDatabase, type Db } from "../src/kernel/db.ts";
import { openHotelKey } from "../src/kernel/hotelKey.ts";
import { MIGRATIONS, programVersion, runMigrations } from "../src/kernel/migrate.ts";
import { newKey } from "../src/kernel/sealing.ts";
import { writeBackup } from "../src/modules/backups/backupFile.ts";
import { lockKey } from "../src/modules/backups/rescueCode.ts";
import { Secret } from "@hms/contract/secret";
import { backupsOf, emptyServer, withBackups } from "./backupHotel.ts";
import { Browser, openHotel, OWNER } from "./hotel.ts";
import { ID_CARD, openForStays } from "./stayHotel.ts";
import { openForSigning } from "./signHotel.ts";
import { tempDir } from "./tempDir.ts";
import { countRows, currentEpoch, startTestServer } from "./testServer.ts";

/** Makes a database of so many pages of 8 kB more. */
const fill = (db: Db, rows: number) => db.prepare(`
  INSERT INTO events (epoch, topic, record, record_id, version, at)
  WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) SELECT '', 'none', 'filler', hex(randomblob(4000)), 1, ? FROM n`).run(rows, Date.now());

const receipts = (db: Db) => db.prepare("SELECT number FROM documents WHERE kind = 'receipt' ORDER BY n").pluck().all() as string[];

test("a busy hotel comes back on an empty computer, with every number still readable and none used twice", async () => {
  const hotel = await openForStays();
  const { server, owner, reserve, arriving, front, codeOf, own } = hotel;
  const { bookingId } = await reserve();
  await front.do("frontOffice.checkIn", arriving(bookingId));
  const doorCode = await codeOf(bookingId);
  const { bookingId: paying } = await reserve({ arrival: hotel.night(1), nights: 2 });
  const payOne = (desk = owner) => desk.do("finance.takePayment", { folioId: own(paying).id, payments: [{ amountKobo: 1_000, method: "cash" }], dueKobo: own(paying).dueKobo });
  // Enough to copy for the desks to work on meanwhile.
  fill(server.db, 4000);
  const { backUp, rescueCode, look } = await withBackups(hotel);

  let isMaking = true;
  const meanwhile = (async () => { let done = 0; while (isMaking) { await payOne(); done++; } return done; })();
  const { file } = await backUp();
  isMaking = false;
  assert.ok(await meanwhile > 3, "the desks did not wait for the backup");
  assert.equal((await look()).items[0].failure, null);
  await payOne();
  await payOne();
  const printed = receipts(server.db);
  const oldEpoch = currentEpoch(server.db);

  const empty = await emptyServer();
  const back = await empty.becomes(file, rescueCode);
  const { db } = back.server;
  const kept = receipts(db);
  assert.ok(kept.length > 0 && kept.length < printed.length, `${kept.length} of ${printed.length}`);
  assert.deepEqual(printed.slice(0, kept.length), kept);
  assert.equal(back.start.hotelName, "Palm View Lodge");
  assert.equal(back.start.restored.to, back.restoredTo, "the time to show");
  assert.deepEqual(db.pragma("integrity_check"), [{ integrity_check: "ok" }]);

  // What is encrypted in the database opens with the key that came along.
  const guestId = db.prepare("SELECT guest_id FROM bookings WHERE id = ?").pluck().get(bookingId);
  assert.equal((await back.owner.do("guests.showIdNumber", { guestId })).number, ID_CARD.number);
  const keyId = db.prepare("SELECT id FROM door_keys WHERE booking_id = ? AND ended_at IS NULL AND sealed_code IS NOT NULL").pluck().get(bookingId);
  assert.equal((await back.owner.do("security.showCode", { keyId })).code, doorCode);

  // What a screen of the lost server still sends is not done again.
  const late = await back.owner.send("finance.takePayment", { folioId: own(paying).id, payments: [{ amountKobo: 1_000, method: "cash" }], dueKobo: 1 }, { [EPOCH_HEADER]: oldEpoch });
  assert.deepEqual([late.status, late.body.error.code], [409, "SERVER_RESTORED"]);

  const { dueKobo, id: folioId } = (await back.owner.read(`finance/bill?folioId=${own(paying).id}`)).body.bill;
  await back.owner.do("finance.takePayment", { folioId, payments: [{ amountKobo: 1_000, method: "cash" }], dueKobo });
  const [series] = (await back.owner.read("it/backups")).body.numberSeries;
  assert.equal(receipts(db).at(-1), `RCT-${series.letters}-${String(kept.length + 1).padStart(5, "0")}`);
  assert.deepEqual([series.lastReceipt, series.lastInvoice, series.lastCreditNote], [kept.at(-1), null, null], "what the auditor needs");
  assert.match(series.reason, /may be on paper/);
  assert.equal((await back.owner.read("it/backups")).body.restored.by, "Bayo Cole");
  assert.match(db.prepare("SELECT after FROM audit_log WHERE command = 'setup.restore'").pluck().get() as string, /Bayo Cole/);
}, 60_000);

/** Every number of these kinds that people were ever told. */
const numbersIn = (db: Db) => db.prepare(`
  SELECT number FROM documents UNION SELECT number FROM bookings UNION SELECT number FROM guests UNION SELECT number FROM folios
  UNION SELECT number FROM accounts UNION SELECT number FROM groups`).pluck().all() as string[];

test("two restores from one file, and the hotel that went on without them, never give out the same number", async () => {
  const hotel = await openForStays();
  const { stay, pay, owner } = hotel;
  const { folioId, bookingId } = await stay();
  await pay(folioId, 1_000);
  const invoiceAndCredit = async (desk: Browser) => {
    const { toInvoiceKobo } = (await desk.read(`finance/bill?folioId=${folioId}`)).body.bill;
    const { invoiceId, invoiceNumber } = await desk.do("finance.issueInvoice", { folioId, totalKobo: toInvoiceKobo });
    const { lines } = (await desk.read(`finance/bill?folioId=${folioId}`)).body.bill;
    const lineIds = lines.filter((line: any) => line.invoiceNumber === invoiceNumber).map(({ id }: any) => id);
    return (await desk.do("finance.creditInvoice", { invoiceId, lineIds, totalKobo: toInvoiceKobo, reason: "Wrong name" })).creditNoteNumber as string;
  };
  await hotel.charge(folioId, 500_000);
  assert.equal(await invoiceAndCredit(owner), "CN-00001");
  const toCompany = await hotel.toCompany(bookingId);
  const { first, rescueCode } = await withBackups(hotel);
  const known = new Set(numbersIn(hotel.server.db));
  const form = { ...await hotel.form({ nights: 1 }), guest: { name: "Sule Bello", phone: "08031110000" } };

  const creditNotes: string[] = [];
  const work = async (desk: Browser) => {
    const { dueKobo } = (await desk.read(`finance/bill?folioId=${folioId}`)).body.bill;
    await desk.do("finance.takePayment", { folioId, payments: [{ amountKobo: 1_000, method: "cash" }], dueKobo });
    creditNotes.push(await invoiceAndCredit(desk));
    await desk.do("reservations.createBooking", form);
    const { accountId } = await desk.do("finance.openAccount", { name: "Aso Ltd", contact: "Mr Musa", creditLimitKobo: 50_000_000 });
    await desk.do("finance.billCompany", { ...toCompany, accountId });
  };
  const added: string[][] = [];
  const workAndCount = async (desk: Browser, db: Db) => {
    await work(desk);
    const numbers = numbersIn(db).filter((number) => !known.has(number));
    assert.ok(numbers.length >= 7, String(numbers));
    added.push(numbers);
  };
  await workAndCount(owner, hotel.server.db);
  for (let again = 0; again < 2; again++) {
    const back = await (await emptyServer()).becomes(first.file, rescueCode);
    await workAndCount(back.owner, back.server.db);
    const [series] = (await back.owner.read("it/backups")).body.numberSeries;
    assert.deepEqual([series.lastCreditNote, creditNotes.at(-1)], ["CN-00001", `CN-${series.letters}-00002`], "after the last one of the backup, with letters of its own");
  }
  const all = added.flat();
  assert.equal(new Set(all).size, all.length, String(all));
  assert.equal(creditNotes[0], "CN-00002", "the hotel that went on without them");
}, 60_000);

test("everyone signs in again, tablets are paired again, and no card waits for a signature", async () => {
  const hotel = await openForSigning();
  const { desk, tablet, makeCode, deskId, reserve, arriving, cardFor, db: old } = hotel;
  const { bookingId } = await reserve();
  await desk.do("signature.askToSign", cardFor(arriving(bookingId)));
  await makeCode(deskId);
  const { backUp, rescueCode } = await withBackups(hotel);
  await makeCode(deskId);
  const { file } = await backUp();
  assert.equal(old.prepare("SELECT count(*) FROM sign_requests WHERE state = 'sent'").pluck().get(), 1);

  const { server } = await (await emptyServer()).becomes(file, rescueCode);
  const { db } = server;
  const moved = (browser: Browser) => { const same = new Browser(server); for (const [name, value] of browser.cookies) same.cookies.set(name, value); return same; };
  assert.equal((await moved(desk).read("people/me")).status, 401);
  assert.equal((await moved(tablet).read("signature/tablet")).body.error.code, "NOT_PAIRED");
  assert.deepEqual(db.prepare("SELECT state, sealed_card FROM sign_requests").all(), [{ state: "ended", sealed_card: null }]);
  assert.equal(db.prepare("SELECT count(*) FROM sign_tablets WHERE ended_at IS NULL").pluck().get(), 0);
  assert.equal(db.prepare("SELECT count(*) FROM sign_desks WHERE code_hash IS NOT NULL").pluck().get(), 0);
  assert.equal(countRows(db, "epochs"), countRows(old, "epochs") + 1, "one new epoch");
}, 60_000);

test("a server that holds a hotel is never restored over, and tells nothing of the folder", async () => {
  const hotel = await openHotel();
  const { first, rescueCode, folder } = await withBackups(hotel);
  const input = { file: first.file, rescueCode, by: "Bayo Cole" };
  assert.equal(await new Browser(hotel.server).refused("setup.restore", input), "ALREADY_SET_UP");
  assert.equal(await hotel.owner.refused("setup.restore", input), "ALREADY_SET_UP");
  assert.equal((await new Browser(hotel.server).read(`setup/backupsIn?folder=${encodeURIComponent(folder)}`)).body.error.code, "NOT_ALLOWED");
  assert.deepEqual(fs.readdirSync(hotel.server.dataDir).filter((name) => name.includes("restor")), []);
});

test("an owner who is made while a backup is being opened keeps the server", async () => {
  const { first, rescueCode } = await withBackups(await openHotel());
  const empty = await emptyServer();
  const restoring = empty.restore(first.file, rescueCode);
  const second = await empty.restore(first.file, rescueCode);
  assert.equal(second.body.error.code, "BEING_RESTORED");
  const db = openDatabase(path.join(empty.server.dataDir, "hotel.db"));
  await new Browser({ ...empty.server, db }).do("setup.createOwner", OWNER);
  db.close();
  assert.equal((await restoring).body.error.code, "ALREADY_SET_UP");
  assert.ok(!fs.existsSync(path.join(empty.server.dataDir, "being-restored")), "nothing readable is left of the other hotel");
});

test("the first screen lists the backups in a folder, newest first, and wrong files are refused", async () => {
  const hotel = await openForStays();
  const { first, folder, rescueCode, look } = await withBackups(hotel);
  fs.writeFileSync(path.join(folder, "holiday.hotelbackup"), "a photo");
  const empty = await emptyServer();
  const list = async (where: string) => (await new Browser(empty.server).read(`setup/backupsIn?folder=${encodeURIComponent(where)}`)).body;
  assert.deepEqual(await list(folder), {
    isThere: true, items: [{ file: first.file, hotelName: "Palm View Lodge", madeAt: first.at, codeMadeAt: (await look()).rescueCode.madeAt, bytes: first.bytes, isNewer: false }],
  });
  assert.deepEqual(await list(path.join(folder, "none")), { isThere: false, items: [] });

  assert.equal(await empty.refused(path.join(folder, "none"), rescueCode), "NO_SUCH_FILE");
  assert.equal(await empty.refused(folder, rescueCode), "NO_SUCH_FILE");
  assert.equal(await empty.refused(path.join(folder, "holiday.hotelbackup"), rescueCode), "NOT_A_BACKUP");
  assert.equal(await empty.refused(first.file, "7K2M-QX9P-4RTB"), "WRONG_CODE");
  for (const far of ["\\\\evil.example\\share\\x.hotelbackup", "//evil.example/share/x.hotelbackup"]) {
    assert.equal(await empty.refused(far, rescueCode), "INVALID_INPUT", far);
    assert.equal((await new Browser(empty.server).read(`setup/backupsIn?folder=${encodeURIComponent(far)}`)).status, 400);
  }
  assert.deepEqual(fs.readdirSync(empty.server.dataDir).filter((name) => name.includes("restor")), [], "nothing is left of them");

  await empty.becomes(first.file, rescueCode.toLowerCase().replaceAll("-", " "));
}, 60_000);

test("a cut, damaged or swapped backup is refused, and restores nothing", async () => {
  const hotel = await openHotel();
  fill(hotel.server.db, 400);
  const { first, backUp, rescueCode } = await withBackups(hotel);
  await hotel.hire("FD");
  const { file: other } = await backUp();
  const good = fs.readFileSync(first.file);
  const headEnd = (file: Buffer) => 19 + file.readUInt32BE(15);
  const body = headEnd(good);
  const flip = (at: number) => { const bad = Buffer.from(good); bad[at]! ^= 1; return bad; };
  const edited = (from: string, to: string) => Buffer.concat([good.subarray(0, 19), Buffer.from(good.subarray(19, body).toString().replace(from, to)), good.subarray(body)]);
  const piece = 1024 * 1024 + 16;
  const second = fs.readFileSync(other);
  const wrong: Record<string, Buffer> = {
    "a changed byte in the database": flip(body + 5000),
    "a changed last byte": flip(good.length - 1),
    "the end cut off": good.subarray(0, -1),
    "cut off in the head": good.subarray(0, body - 10),
    "only the head": good.subarray(0, body),
    "something added": Buffer.concat([good, Buffer.from("x")]),
    "another time in the head": edited(`"madeAt":${first.at}`, `"madeAt":${first.at + 1}`),
    "the head of another backup of this hotel": Buffer.concat([second.subarray(0, headEnd(second)), good.subarray(body)]),
    "cut off between two pieces": good.subarray(0, body + piece),
    "two pieces changed about": Buffer.concat([good.subarray(0, body), good.subarray(body + piece, body + 2 * piece), good.subarray(body, body + piece), good.subarray(body + 2 * piece)]),
  };
  const empty = await emptyServer();
  const file = path.join(tempDir(), "bad.hotelbackup");
  for (const [what, bytes] of Object.entries(wrong)) {
    fs.writeFileSync(file, bytes);
    const { status, body: answer } = await empty.restore(file, rescueCode);
    assert.deepEqual([what, status, answer.error?.code], [what, 422, "DAMAGED"]);
  }
  await empty.becomes(other, rescueCode);
}, 60_000);

/** A backup of a database that another version of this program made. */
async function backupOf(version: number, migrationsDir: string) {
  const dir = tempDir();
  const database = path.join(dir, "hotel.db");
  const db = openDatabase(database);
  runMigrations(db, { migrationsDir, backupDir: dir, log: pino({ level: "silent" }) });
  openHotelKey(db, dir);
  db.exec(`
    UPDATE hotel SET name = 'Palm View Lodge';
    INSERT INTO epochs (epoch, started_at, after_seq) VALUES ('11111111-1111-1111-1111-111111111111', 1, 0);
    INSERT INTO staff (id, name, job_title, department, level, created_at, updated_at) VALUES ('p', 'Olu Ade', 'Manager', 'Management', 'Manager', 1, 1);`);
  db.pragma("journal_mode = DELETE");
  db.close();
  const code = new Secret("7K2M-QX9P-4RTB");
  const backupKey = newKey();
  const file = path.join(dir, "old.hotelbackup");
  writeBackup(database, file, {
    hotelName: "Palm View Lodge", madeAt: 5, codeMadeAt: 1, schemaVersion: version, locks: { rescueCode: await lockKey(code, backupKey) }, backupKey,
    keys: { hotelKey: fs.readFileSync(path.join(dir, "hotel.key"), "utf8") },
  });
  return { file, code: code.reveal() };
}

test("a backup from an older version is brought up to date, and one from a newer version waits for that version", async () => {
  const older = tempDir();
  for (const name of fs.readdirSync(MIGRATIONS)) if (name < "0011") fs.copyFileSync(path.join(MIGRATIONS, name), path.join(older, name));
  const newer = await backupOf(programVersion() + 1, MIGRATIONS);
  const empty = await emptyServer();
  assert.equal(await empty.refused(newer.file, newer.code), "NEWER_VERSION");

  const old = await backupOf(10, older);
  assert.equal((await empty.restore(old.file, old.code)).status, 200);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const { hotelName, hasOwner } = await empty.start();
  assert.deepEqual([hotelName, hasOwner], ["Palm View Lodge", true]);
  assert.deepEqual(fs.readdirSync(empty.server.dataDir).filter((name) => /restor|before/.test(name)), []);
});

test("the restored hotel is still there after the next start, in the same epoch", async () => {
  const { first, rescueCode } = await withBackups(await openHotel());
  const empty = await emptyServer();
  const { server } = await empty.becomes(first.file, rescueCode);
  const epoch = currentEpoch(server.db);
  server.db.close();
  await empty.server.stop();
  const again = await startTestServer(empty.server.dataDir);
  assert.equal(currentEpoch(again.db), epoch);
  assert.equal(countRows(again.db, "staff"), 1);
});

test("when the files are held for a moment it tries again, and when they stay held the server is empty as before", async () => {
  const { first, rescueCode } = await withBackups(await openHotel());
  const empty = await emptyServer();
  const real = fs.renameSync;
  for (const stuckAt of ["restored", "hotel.db"]) {
    const held = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (path.basename(String(to)) === stuckAt) throw Object.assign(new Error("held"), { code: "EPERM" });
      real(from, to);
    });
    assert.equal(await empty.refused(first.file, rescueCode), "NOT_IN_PLACE");
    held.mockRestore();
    assert.deepEqual(fs.readdirSync(empty.server.dataDir).filter((name) => name.includes("restored")), []);
  }
  let times = 0;
  const held = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    if (path.basename(String(to)) === "hotel.db" && ++times < 3) throw Object.assign(new Error("held"), { code: "EPERM" });
    real(from, to);
  });
  await empty.becomes(first.file, rescueCode);
  held.mockRestore();
}, 60_000);

test("what a crash left of a restore or a backup is removed at the next start", async () => {
  const dataDir = tempDir();
  for (const name of ["being-restored", "backup-work"]) {
    fs.mkdirSync(path.join(dataDir, name));
    fs.writeFileSync(path.join(dataDir, name, "hotel.key"), "readable");
  }
  await startTestServer(dataDir);
  assert.deepEqual(fs.readdirSync(dataDir).filter((name) => name.includes("-restored") || name.includes("work")), []);
});
