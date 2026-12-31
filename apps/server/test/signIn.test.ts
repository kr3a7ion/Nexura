import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { me } from "@hms/contract/people/reads";
import { Secret } from "@hms/contract/secret";
import { expect, test } from "vitest";
import { tidy } from "../src/jobs/tidy.ts";
import { createPasswords, type Passwords } from "../src/modules/people/passwords.ts";
import { createParts } from "../src/parts.ts";
import { refusal } from "../src/runner/refusal.ts";
import { Browser, openHotel, OWNER } from "./hotel.ts";
import { tempDir } from "./tempDir.ts";
import { quickParts, quickPasswords, waits } from "./testParts.ts";
import { countRows, startTestServer, type TestServer } from "./testServer.ts";

const hashOf = ({ db }: TestServer, username: string) =>
  db.prepare("SELECT password_hash FROM users WHERE username = ?").pluck().get(username) as string;

/** Lets 15 minutes pass for every lock. */
const passLocks = ({ db }: TestServer) => db.exec("UPDATE sign_in_failures SET locked_until = 1 WHERE locked_until IS NOT NULL");

test("the server as it ships hashes with Argon2id at OWASP's strength, salted", async () => {
  const { server, owner } = await openHotel(createParts());
  assert.match(hashOf(server, OWNER.username), /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  const code = server.db.prepare("SELECT code_hash FROM owner_reset_codes").pluck().get() as string;
  assert.match(code, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  assert.equal((await new Browser(server).signIn(OWNER.username, OWNER.password)).status, 200);
  const before = hashOf(server, OWNER.username);
  await owner.do("people.changePassword", { current: OWNER.password, next: "another-1-now" });
  await owner.do("people.changePassword", { current: "another-1-now", next: OWNER.password });
  assert.notEqual(hashOf(server, OWNER.username), before, "the same password has another hash");
});

test("signs in ignoring case and spaces, and says who one is", async () => {
  const { server, owner } = await openHotel();
  const desk = new Browser(server);
  assert.deepEqual(await desk.signIn(" Olu.ADE ", OWNER.password), { status: 200, body: { mustChange: false } });
  const { body } = await desk.read("people/me");
  assert.deepEqual(me.result.parse(body), body, "the answer has the declared shape and nothing more");
  assert.deepEqual([body.name, body.role, body.level, body.isOwner, body.device], [OWNER.name, "MGT", "Manager", true, null]);
  await desk.do("people.signOut");
  assert.equal(desk.cookies.size, 0);
  assert.equal((await desk.read("people/me")).status, 401);
  assert.equal((await owner.read("people/me")).status, 200, "the other desk stays signed in");
});

test("the cookie is a random token no script can read, and the server keeps only its hash", async () => {
  const { server, owner } = await openHotel();
  const desk = new Browser(server);
  await desk.signIn(OWNER.username, OWNER.password);
  const [cookie] = desk.setCookies;
  assert.match(cookie!, /^hms_session=[\w-]{43}; Max-Age=57600; Path=\/; Expires=[^;]+; HttpOnly; SameSite=Strict$/);
  const token = desk.cookies.get("hms_session")!;
  assert.notEqual(token, owner.cookies.get("hms_session"));
  for (const table of server.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all() as string[]) {
    const rows = JSON.stringify(server.db.prepare(`SELECT * FROM ${table}`).all());
    assert.ok(!rows.includes(token) && !rows.includes(OWNER.password), table);
  }
  const thief = new Browser(server);
  thief.cookies.set("hms_session", server.db.prepare("SELECT token_hash FROM sessions").pluck().get() as string);
  assert.equal((await thief.read("people/me")).status, 401, "the hash is no way in");
});

test("a session ends by itself, and a stolen one is worth nothing without its device", async () => {
  const { server, owner } = await openHotel();
  await owner.do("it.registerDevice", { name: "Front desk 1" });
  const thief = new Browser(server);
  thief.cookies.set("hms_session", owner.cookies.get("hms_session")!);
  assert.equal((await thief.read("people/me")).status, 401);
  assert.equal((await owner.read("people/me")).status, 200);
  server.db.prepare("UPDATE sessions SET expires_at = ?").run(Date.now() - 1);
  assert.equal((await owner.read("people/me")).status, 401);
});

test("a restored copy lets nobody in on an old session, and old sessions and tries are cleared away", async () => {
  const { server, owner } = await openHotel();
  await new Browser(server).signIn("nobody.here", "x");
  await server.stop();
  fs.rmSync(path.join(server.dataDir, "last-saved.mark"));
  const restored = await startTestServer(server.dataDir, quickParts);
  const desk = new Browser(restored);
  desk.cookies.set("hms_session", owner.cookies.get("hms_session")!);
  assert.equal((await desk.read("people/me")).status, 401);
  await desk.signIn(OWNER.username, OWNER.password);
  assert.equal((await desk.read("people/me")).status, 200);

  await tidy.run({}, { db: restored.db, now: Date.now() + 15 * 60 * 60_000 } as Parameters<typeof tidy.run>[1]);
  assert.deepEqual([countRows(restored.db, "sessions"), countRows(restored.db, "sign_in_failures")], [1, 1]);
  await tidy.run({}, { db: restored.db, now: Date.now() + 25 * 60 * 60_000 } as Parameters<typeof tidy.run>[1]);
  assert.deepEqual([countRows(restored.db, "sessions"), countRows(restored.db, "sign_in_failures")], [0, 0]);
});

test("a wrong password and an unknown username get the same answer after the same work", async () => {
  const checked: (string | null)[] = [];
  const real = quickPasswords();
  const watched: Passwords = { ...real, matches: (hashed, text) => { checked.push(hashed); return real.matches(hashed, text); } };
  const { server } = await openHotel(createParts(watched, async () => {}));
  const answers = [];
  for (const username of [OWNER.username, "nobody.here"]) answers.push(await new Browser(server).signIn(username, "nope"));
  for (const { body } of answers) delete body.error.requestId;
  assert.deepEqual(answers[0], answers[1]);
  assert.deepEqual([answers[0]!.body.error.code, answers[0]!.body.error.message], ["WRONG_PASSWORD", "Wrong username or password."]);
  assert.deepEqual(answers[0]!.body.error.details, { triesLeft: 4 });
  assert.deepEqual(checked, [hashOf(server, OWNER.username), null]);
});

test("looking up nobody takes as long as checking a real password", async () => {
  const passwords = createPasswords();
  const hashed = await passwords.hash(new Secret("palmview2026"));
  await passwords.matches(null, new Secret("warm up"));
  const time = async (against: string | null) => {
    const startedAt = performance.now();
    for (let i = 0; i < 5; i++) await passwords.matches(against, new Secret("wrong"));
    return performance.now() - startedAt;
  };
  const [known, unknown] = [await time(hashed), await time(null)];
  assert.ok(unknown > known / 3 && unknown < known * 3, `${known} ms against ${unknown} ms`);
});

test("a username nobody has is not kept as it was typed", async () => {
  const { server } = await openHotel();
  await new Browser(server).signIn("my-secret-typed-here", "x");
  assert.doesNotMatch(JSON.stringify(server.db.prepare("SELECT * FROM sign_in_failures").all()), /my-secret/);
});

test("five wrong tries lock the username for 15 minutes, known or not, and lock nobody else", async () => {
  const { server, hire } = await openHotel();
  const other = await hire("HK");
  const desk = new Browser(server);
  for (const username of [OWNER.username, "nobody.here"]) {
    for (let left = 4; left >= 0; left--) {
      assert.equal((await desk.signIn(username, "wrong")).body.error.details.triesLeft, left);
    }
    const { status, body } = await desk.signIn(` ${username.toUpperCase()}`, OWNER.password);
    assert.deepEqual([status, body.error.code, body.error.message], [429, "LOCKED", "This username is locked for 15 minutes."]);
    expect(body.error.details.until - Date.now()).toBeGreaterThan(14 * 60_000);
    expect(body.error.details.until - Date.now()).toBeLessThanOrEqual(15 * 60_000);
  }
  assert.equal((await desk.signIn(other.username, other.password)).status, 200);
  passLocks(server);
  assert.equal((await desk.signIn(OWNER.username, "wrong")).body.error.details.triesLeft, 4, "the count begins again");
  assert.equal((await desk.signIn(OWNER.username, OWNER.password)).status, 200);
  assert.equal((await desk.signIn(OWNER.username, "wrong")).body.error.details.triesLeft, 4, "a right password clears it");
});

test("fifty tries at once are still five", async () => {
  const { server } = await openHotel();
  const answers = await Promise.all(Array.from({ length: 50 }, (_, i) => new Browser(server).signIn(OWNER.username, `guess-${i}`)));
  assert.equal(answers.filter(({ body }) => body.error.code === "WRONG_PASSWORD").length, 5);
  assert.equal(answers.filter(({ body }) => body.error.code === "LOCKED").length, 45);
});

test("a lock holds on one registered device, browsers without one share a lock, and tries get slower", async () => {
  const { server, owner } = await openHotel();
  const [one, two] = [new Browser(server), new Browser(server)];
  for (const [i, desk] of [one, two].entries()) {
    await desk.signIn(OWNER.username, OWNER.password);
    await desk.do("it.registerDevice", { name: `Desk ${i}` });
    await desk.do("people.signOut");
  }
  waits.length = 0;
  for (let i = 0; i < 5; i++) await new Browser(server).signIn(OWNER.username, "wrong");
  assert.equal((await new Browser(server).signIn(OWNER.username, OWNER.password)).body.error.code, "LOCKED", "a new browser gains nothing");
  assert.deepEqual(waits, [0, 0, 0, 0, 0]);

  for (let i = 0; i < 5; i++) await one!.signIn(OWNER.username, "wrong");
  assert.deepEqual(waits.slice(5), [1000, 2000, 3000, 4000, 5000]);
  assert.equal((await one!.signIn(OWNER.username, OWNER.password)).body.error.code, "LOCKED");
  assert.equal((await two!.signIn(OWNER.username, OWNER.password)).status, 200, "the colleague's own desk still works");

  const made = new Browser(server);
  made.cookies.set("hms_device", "made-up");
  assert.equal((await made.signIn(OWNER.username, OWNER.password)).body.error.code, "LOCKED", "an invented device is none");
  const staff = (await owner.read("people/staff")).body.items;
  assert.ok(staff[0].account.lockedUntil > Date.now());
});

test("a lock is in the audit log, without what was typed", async () => {
  const { server, ownerId } = await openHotel();
  for (let i = 0; i < 6; i++) await new Browser(server).signIn(OWNER.username, "typed-wrong-1");
  const lines = server.db.prepare("SELECT command, record_id, after FROM audit_log WHERE after LIKE '%lockedOn%'").all();
  assert.deepEqual(lines, [{ command: "people.signIn", record_id: ownerId, after: '{"lockedOn":"any other browser"}' }]);
  assert.doesNotMatch(JSON.stringify(server.db.prepare("SELECT * FROM audit_log").all()), /typed-wrong/);
});

test("too many people at once are told to wait, and lose no try", async () => {
  let busy = false;
  const passwords = quickPasswords();
  const { server } = await openHotel(createParts({ ...passwords, isBusy: () => busy }, async () => {}));
  busy = true;
  for (let i = 0; i < 6; i++) assert.equal((await new Browser(server).signIn(OWNER.username, "x")).body.error.code, "BUSY");
  busy = false;
  assert.equal((await new Browser(server).signIn(OWNER.username, OWNER.password)).status, 200);

  const checks = Array.from({ length: 30 }, () => passwords.matches(null, new Secret("x")));
  assert.equal(passwords.isBusy(), true);
  assert.deepEqual(new Set(await Promise.all(checks)), new Set([false]));
  assert.equal(passwords.isBusy(), false);

  // Busy only once the sign-in has begun: the try is given back.
  const full: Passwords = { ...passwords, matches: async () => { throw refusal("BUSY", "Busy."); } };
  const late = await startTestServer(server.dataDir, createParts(full, async () => {}));
  for (let i = 0; i < 6; i++) assert.equal((await new Browser(late).signIn(OWNER.username, "x")).body.error.code, "BUSY");
  assert.equal(late.db.prepare("SELECT sum(fails) FROM sign_in_failures").pluck().get(), 0);
});

test("no hashing happens while the hotel's records are locked for writing", async () => {
  const seen: boolean[] = [];
  let server: TestServer | undefined;
  const real = quickPasswords();
  /** True when another connection can take the write lock. */
  const canWrite = () => {
    if (!server) return true;
    server.db.pragma("busy_timeout = 0");
    try {
      server.db.exec("BEGIN IMMEDIATE; ROLLBACK;");
      return true;
    } catch {
      return false;
    }
  };
  const watched: Passwords = {
    ...real,
    hash: (text) => { seen.push(canWrite()); return real.hash(text); },
    matches: (hashed, text) => { seen.push(canWrite()); return real.matches(hashed, text); },
  };
  const hotel = await openHotel(createParts(watched, async () => {}));
  server = hotel.server;
  await hotel.hire("HK");
  assert.equal(seen.length, 6, "the owner's password and code, a temporary password, one sign-in, and the old and new password");
  assert.ok(seen.every(Boolean));
});

test("a password changed while it is being checked does not let the old one in", async () => {
  const real = quickPasswords();
  let during: (() => void) | undefined;
  const passwords: Passwords = {
    ...real,
    async matches(hashed, text) {
      const right = await real.matches(hashed, text);
      during?.();
      return right;
    },
  };
  const { server, owner } = await openHotel(createParts(passwords, async () => {}));
  during = () => server.db.exec("UPDATE users SET password_hash = 'changed'");
  assert.equal((await new Browser(server).signIn(OWNER.username, OWNER.password)).body.error.code, "WRONG_PASSWORD");
  during = () => server.db.exec("DELETE FROM sessions");
  server.db.prepare("UPDATE users SET password_hash = ?").run(await real.hash(new Secret(OWNER.password)));
  const answer = await owner.send("people.changePassword", { current: OWNER.password, next: "another-1-now" });
  assert.equal(answer.status, 401, "the session ended while the password was checked");
});

test("sending the same change of password twice does it once, and is not a wrong try", async () => {
  const { server, owner } = await openHotel();
  const input = { current: OWNER.password, next: "another-1-now" };
  for (let i = 0; i < 2; i++) {
    assert.equal((await owner.send("people.changePassword", input, { "idempotency-key": "the-same-press" })).status, 200);
  }
  assert.equal(server.db.prepare("SELECT count(*) FROM sign_in_failures").pluck().get(), 0);
  const signIn = { username: OWNER.username, password: "another-1-now" };
  const desk = new Browser(server);
  await desk.send("people.signIn", signIn, { "idempotency-key": "sign-in-press" });
  const again = await new Browser(server).send("people.signIn", signIn, { "idempotency-key": "sign-in-press" });
  assert.equal(again.body.error.code, "ALREADY_DONE", "a repeat never says it is signed in without a session");
});

test("choosing a password: long enough, a number, not a common one, not the username, not the same", async () => {
  const { server, owner } = await openHotel();
  const change = async (next: string) => (await owner.send("people.changePassword", { current: OWNER.password, next })).body.error;
  assert.equal((await change("short1")).message, "Use at least 8 characters.");
  assert.equal((await change("no-number-here")).message, "Include at least one number.");
  assert.equal((await change("Password123")).code, "WEAK_PASSWORD");
  assert.equal((await change("xx-Olu.Ade-1")).code, "WEAK_PASSWORD");
  assert.equal((await change(OWNER.password)).message, "Choose a new password.");
  assert.equal(await owner.refused("people.changePassword", { current: "wrong", next: "another-1-now" }), "WRONG_PASSWORD");

  const other = new Browser(server);
  await other.signIn(OWNER.username, OWNER.password);
  await owner.do("people.changePassword", { current: OWNER.password, next: "another-1-now" });
  assert.equal((await other.read("people/me")).status, 401, "the other session ends");
  assert.equal((await owner.read("people/me")).status, 200, "this one goes on");
});

test("whoever sits down at an open desk cannot try passwords without end", async () => {
  const { owner } = await openHotel();
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push(await owner.refused("people.changePassword", { current: `guess-${i}`, next: "another-1-now" }));
  assert.deepEqual(codes, [...Array(5).fill("WRONG_PASSWORD"), "LOCKED"]);
});

test("the owner's reset code lets them choose a new password once, and gives the next code", async () => {
  const { server, owner, resetCode } = await openHotel();
  assert.match(resetCode, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  const desk = new Browser(server);
  const use = (code: string, password = "forgotten-1-new") => desk.send("people.useResetCode", { username: OWNER.username, code, password });
  assert.equal((await use("AAAA-AAAA-AAAA")).body.error.message, "Wrong username or reset code.");

  const { status, body } = await use(resetCode.toLowerCase().replaceAll("-", " "));
  assert.equal(status, 200);
  assert.notEqual(body.newCode, resetCode);
  assert.equal((await owner.read("people/me")).status, 401, "the owner's sessions end");
  assert.equal((await desk.read("people/me")).status, 401, "the code is not a sign-in");
  assert.equal((await desk.signIn(OWNER.username, OWNER.password)).status, 422);
  assert.equal((await desk.signIn(OWNER.username, "forgotten-1-new")).status, 200);
  assert.equal((await use(resetCode)).body.error.code, "WRONG_PASSWORD", "a used code is worth nothing");
  assert.equal((await use(body.newCode, "forgotten-2-new")).status, 200);
});

test("wrong reset codes count with wrong passwords, and only the owner has a code", async () => {
  const { server, resetCode, hire } = await openHotel();
  const manager = await hire("MGT", "second");
  const desk = new Browser(server);
  const use = async (username: string, code: string) =>
    (await desk.send("people.useResetCode", { username, code, password: "forgotten-1-new" })).body.error?.code;
  assert.equal(await use("second", resetCode), "WRONG_PASSWORD");
  assert.equal(await use("nobody.here", resetCode), "WRONG_PASSWORD");
  assert.equal(await manager.desk.refused("people.makeResetCode", { password: manager.password }), "NOT_OWNER");
  for (let i = 0; i < 3; i++) await desk.signIn(OWNER.username, "wrong");
  for (let i = 0; i < 2; i++) await use(OWNER.username, "wrong");
  assert.equal(await use(OWNER.username, resetCode), "LOCKED");
});

test("an owner who lost the code makes another with their password", async () => {
  const { owner, resetCode, server } = await openHotel();
  assert.equal(await owner.refused("people.makeResetCode", { password: "wrong" }), "WRONG_PASSWORD");
  const { newCode } = await owner.do("people.makeResetCode", { password: OWNER.password });
  const use = (code: string) => new Browser(server).send("people.useResetCode", { username: OWNER.username, code, password: "forgotten-1-new" });
  assert.equal((await use(resetCode)).status, 422);
  assert.equal((await use(newCode)).status, 200);
});

test("a new server has no account at all, so no password anyone could know", async () => {
  const server = await startTestServer(tempDir(), quickParts);
  assert.equal(server.db.prepare("SELECT count(*) FROM users").pluck().get(), 0);
  for (const [username, password] of [["admin", "admin"], ["halima.bako", "demo123"], ["", ""]] as const) {
    assert.equal((await new Browser(server).signIn(username, password)).body.error.code, "WRONG_PASSWORD");
  }
});
