// The rules of the front end's accounts.test.ts and staff.test.ts, asked of the server.
import assert from "node:assert/strict";
import { roles, staff } from "@hms/contract/people/reads";
import { describe, test } from "vitest";
import { Browser, openHotel, OWNER } from "./hotel.ts";
import { countRows } from "./testServer.ts";

type Hotel = Awaited<ReturnType<typeof openHotel>>;

const person = async ({ owner }: Pick<Hotel, "owner">, personId: string) => {
  const { items } = (await owner.read("people/staff?limit=200")).body;
  return items.find((each: any) => each.personId === personId);
};
const create = (desk: Browser, username: string, role: string) =>
  desk.send("people.createUser", { name: `New ${username}`, username, role });

describe("staff accounts", () => {
  test("only HR, IT or a manager can create accounts, and only a manager a manager, IT or HR", async () => {
    const { owner, hire } = await openHotel();
    const cleaner = await hire("HK");
    assert.equal((await create(cleaner.desk, "x.y", "HK")).body.error.code, "NOT_ALLOWED");
    // Also when a manager opens the screen for them.
    await owner.do("people.setRoleDepartment", { role: "HK", department: "hr", isOpen: true });
    assert.equal((await create(cleaner.desk, "x.y", "HK")).body.error.message, "Only HR, IT or a manager can create accounts.");

    for (const role of ["IT", "HR"] as const) {
      const { desk } = await hire(role);
      assert.equal((await create(desk, `by.${role}`, "HK")).status, 200);
      for (const wanted of ["MGT", "IT", "HR"]) {
        const { error } = (await create(desk, `a.${wanted}`, wanted)).body;
        assert.equal(error.message, "Only a manager can create manager, IT or HR accounts.");
      }
    }
    assert.equal((await create(owner, "odd.role", "XYZ")).body.error.message, "Choose a role.");
    assert.equal((await owner.send("people.createUser", { name: " ", username: "", role: "HK" })).body.error.message, "Enter a name and username.");
    assert.equal((await create(owner, "tola bello", "HK")).body.error.field, "username");
  });

  test("a new account waits for its person, who must choose a password before anything opens", async () => {
    const { server, owner } = await openHotel();
    const made = (await create(owner, "test.user", "HR")).body;
    assert.match(made.temporaryPassword, /^[a-z2-9]{10}$/);
    assert.equal((await person({ owner }, made.personId)).account.status, "Waiting for first sign-in");

    const desk = new Browser(server);
    assert.deepEqual((await desk.signIn("test.user", made.temporaryPassword)).body, { mustChange: true });
    const me = (await desk.read("people/me")).body;
    assert.deepEqual([me.mustChange, me.screens, me.departments], [true, [], []]);
    assert.equal(await desk.refused("people.createUser", { name: "A", username: "a", role: "HK" }), "MUST_CHANGE_PASSWORD");
    for (const path of ["people/staff", "settings/hotel"]) assert.equal((await desk.read(path)).status, 403, path);
    assert.equal((await fetch(`${server.url}/v1/live`, { headers: desk.headers() })).status, 403);

    const same = { current: made.temporaryPassword, next: made.temporaryPassword };
    const refused = (await desk.send("people.changePassword", same)).body.error;
    // A temporary password may have no number. Either way it cannot be kept.
    assert.ok(["Choose a password different from the temporary one.", "Include at least one number."].includes(refused.message));
    await desk.do("people.changePassword", { current: made.temporaryPassword, next: "newpass-123" });
    assert.equal((await person({ owner }, made.personId)).account.status, "Active");
    assert.ok((await desk.read("people/me")).body.screens.includes("staff-directory"));
    assert.deepEqual((await new Browser(server).signIn("test.user", "newpass-123")).body, { mustChange: false });
  });

  test("a username is given once, whatever its case, and the owner's is taken too", async () => {
    const { owner } = await openHotel();
    await create(owner, "halima.bako", "STH");
    assert.equal((await create(owner, " Halima.Bako", "STH")).body.error.message, "That username is taken.");
    assert.equal((await create(owner, OWNER.username.toUpperCase(), "HK")).body.error.code, "USERNAME_TAKEN");
  });

  test("a new account gets a staff record in the role's department", async () => {
    const { owner } = await openHotel();
    const { personId } = (await create(owner, "bisi.okon", "FD")).body;
    const { account, ...record } = await person({ owner }, personId);
    assert.deepEqual(record, {
      personId, name: "New bisi.okon", jobTitle: "Front Desk", department: "Front Desk", level: "Staff", leftOn: null, blockedScreens: [],
    });
    assert.deepEqual(account, { username: "bisi.okon", role: "FD", status: "Waiting for first sign-in", lockedUntil: null });
  });

  test("a second manager works with the password they chose, not the temporary one", async () => {
    const { server, hire } = await openHotel();
    const second = await hire("MGT", "second.mgr");
    await create(second.desk, "third.mgr", "MGT");
    assert.equal((await new Browser(server).signIn("second.mgr", second.password)).status, 200);
  });

  test("an account made by mistake is taken back, but not after its person has signed in", async () => {
    const { server, owner, hire } = await openHotel();
    const { personId } = (await create(owner, "sam", "HK")).body;
    const officer = await hire("HR");
    assert.equal(await officer.desk.refused("people.removeNewUser", { personId }), "NOT_YOURS");
    await owner.do("people.removeNewUser", { personId });
    assert.equal(await person({ owner }, personId), undefined);
    assert.equal(server.db.prepare("SELECT count(*) FROM users WHERE username = 'sam'").pluck().get(), 0);
    // A reset gives a temporary password again. That does not make the person new.
    await owner.do("people.resetPassword", { personId: officer.personId });
    assert.equal(await owner.refused("people.removeNewUser", { personId: officer.personId }), "HAS_SIGNED_IN");
  });
});

describe("resetting and unlocking", () => {
  test("a reset gives a temporary password, ends every session and opens a lock", async () => {
    const { server, owner, hire } = await openHotel();
    const { desk, personId, username, password } = await hire("FD");
    for (let i = 0; i < 5; i++) await new Browser(server).signIn(username, "wrong");
    const { temporaryPassword } = await owner.do("people.resetPassword", { personId });
    assert.equal((await desk.read("people/me")).status, 401);
    assert.equal((await new Browser(server).signIn(username, password)).body.error.code, "WRONG_PASSWORD");
    assert.deepEqual((await desk.signIn(username, temporaryPassword)).body, { mustChange: true });
  });

  test("nobody resets their own, and only a manager resets a manager's, IT's or HR's", async () => {
    const { owner, ownerId, hire } = await openHotel();
    const it = await hire("IT");
    const officer = await hire("HR");
    assert.equal(await owner.refused("people.resetPassword", { personId: ownerId }), "NOT_YOURS");
    for (const [desk, personId] of [[it.desk, ownerId], [it.desk, officer.personId], [officer.desk, it.personId], [it.desk, it.personId]] as const) {
      assert.equal(await desk.refused("people.resetPassword", { personId }), "NOT_YOURS");
    }
    assert.equal((await owner.read("people/me")).status, 200);
    assert.equal(await owner.refused("people.resetPassword", { personId: "nobody" }), "NO_SUCH_PERSON");
  });

  test("IT or a manager opens a locked username early", async () => {
    const { server, owner, hire } = await openHotel();
    const it = await hire("IT");
    const officer = await hire("HR");
    const { personId, username, password } = await hire("FD");
    assert.equal(await it.desk.refused("people.unlockUsername", { personId }), "NOT_LOCKED");
    for (let i = 0; i < 5; i++) await new Browser(server).signIn(username, "wrong");
    assert.ok((await person({ owner }, personId)).account.lockedUntil > Date.now());
    assert.equal(await officer.desk.refused("people.unlockUsername", { personId }), "NOT_YOURS");
    await it.desk.do("people.unlockUsername", { personId });
    assert.equal((await new Browser(server).signIn(username, password)).status, 200);
  });
});

describe("levels, roles and blocks", () => {
  test("HR and managers change anyone's, a department's manager their own department's, nobody their own", async () => {
    const { owner, ownerId, hire } = await openHotel();
    const officer = await hire("HR");
    const lead = await hire("FD", "lead");
    const clerk = await hire("RSV", "clerk");
    const waiter = await hire("RT", "waiter");
    const level = (desk: Browser, personId: string, to: string) => desk.send("people.setLevel", { personId, level: to });

    assert.equal((await level(owner, ownerId, "Staff")).body.error.message, "Nobody changes their own level, title or access.");
    assert.equal((await level(lead.desk, clerk.personId, "Supervisor")).body.error.message, "Only HR or this department's manager can change this.");
    assert.equal((await level(officer.desk, lead.personId, "Manager")).status, 200);
    assert.equal((await level(lead.desk, clerk.personId, "Supervisor")).status, 200);
    assert.equal((await level(lead.desk, clerk.personId, "Manager")).body.error.message, "Only HR makes someone a manager.");
    assert.equal((await level(lead.desk, waiter.personId, "Staff")).status, 403);
    assert.equal((await level(lead.desk, lead.personId, "Staff")).status, 403);
    assert.equal((await level(clerk.desk, waiter.personId, "Supervisor")).status, 403);
    await level(owner, clerk.personId, "Manager");
    assert.equal((await level(lead.desk, clerk.personId, "Staff")).body.error.message, "Only HR changes a manager.");
  });

  test("a department's manager sees their own department, and no sign-ins", async () => {
    const { owner, hire } = await openHotel();
    const lead = await hire("FD", "lead");
    const clerk = await hire("RSV", "clerk");
    await hire("HK");
    const all = (await owner.read("people/staff")).body;
    assert.deepEqual(staff.result.parse(all), all);
    assert.equal(all.items.length, 4);
    assert.equal((await lead.desk.read("people/staff")).body.error.code, "NOT_ALLOWED", "not for ordinary staff");
    await owner.do("people.setLevel", { personId: lead.personId, level: "Manager" });
    const own = (await lead.desk.read("people/staff")).body;
    assert.deepEqual(staff.result.parse(own), own);
    assert.deepEqual(own.items.map((each: any) => each.personId), [lead.personId, clerk.personId]);
    assert.ok(own.items.every((each: any) => !("account" in each)));
  });

  test("the staff list comes in pages that leave nobody out", async () => {
    const { owner } = await openHotel();
    for (let i = 0; i < 6; i++) await create(owner, `user${i}`, "HK");
    const names: string[] = [];
    let after = "";
    for (let page = 0; page < 4; page++) {
      const { items, next } = (await owner.read(`people/staff?limit=2&after=${after}`)).body;
      names.push(...items.map((each: any) => each.name));
      after = next;
    }
    assert.equal(after, null);
    assert.equal(new Set(names).size, 7);
    assert.equal((await owner.read("people/staff?limit=1000")).status, 400);
  });

  test("a new role brings its department and its screens at once", async () => {
    const { owner, hire } = await openHotel();
    const { desk, personId } = await hire("FD");
    await owner.do("people.setLevel", { personId, level: "Supervisor" });
    await owner.do("people.setRole", { personId, role: "RSV" });
    assert.equal((await person({ owner }, personId)).level, "Supervisor", "the same department");
    await owner.do("people.setRole", { personId, role: "HK" });
    const me = (await desk.read("people/me")).body;
    assert.deepEqual([me.role, me.department, me.level], ["HK", "Housekeeping", "Staff"]);
    assert.ok(me.screens.includes("hk-board") && !me.screens.includes("check-in"));
    await owner.do("people.setRole", { personId, role: "MGT" });
    assert.equal((await desk.read("people/me")).body.level, "Manager");
  });

  test("the last manager cannot go, and HR cannot take a manager, IT or HR away", async () => {
    const { owner, ownerId, hire } = await openHotel();
    const officer = await hire("HR");
    const leave = { personId: ownerId, lastDay: "2026-01-31", reason: "Moved" };
    assert.equal(await officer.desk.refused("people.markLeft", leave), "NOT_YOURS");
    assert.equal(await owner.refused("people.markLeft", leave), "NOT_YOURS");
    assert.equal(await owner.refused("people.setRole", { personId: ownerId, role: "FD" }), "NOT_YOURS");
    // Also when another manager would remain.
    const others = [await hire("MGT", "second"), await hire("IT"), await hire("HR", "other.hr")];
    for (const { personId } of [{ personId: ownerId }, ...others]) {
      assert.equal(await officer.desk.refused("people.markLeft", { ...leave, personId }), "NOT_YOURS");
    }
    await owner.do("people.markLeft", { ...leave, personId: others[1]!.personId });
    await others[0]!.desk.do("people.markLeft", leave);
  });

  test("HR lowers no hotel manager, and only a hotel manager resets a department manager's password", async () => {
    const { owner, ownerId, hire } = await openHotel();
    const officer = await hire("HR");
    const it = await hire("IT");
    const lead = await hire("FD");
    assert.equal(await officer.desk.refused("people.setLevel", { personId: ownerId, level: "Staff" }), "NOT_YOURS");
    await it.desk.do("people.resetPassword", { personId: lead.personId });
    await owner.do("people.setLevel", { personId: lead.personId, level: "Manager" });
    for (const { desk } of [officer, it]) assert.equal(await desk.refused("people.resetPassword", { personId: lead.personId }), "NOT_YOURS");
    await owner.do("people.resetPassword", { personId: lead.personId });
  });

  test("a department's manager lifts their own blocks, and none that HR or a hotel manager set", async () => {
    const { owner, hire } = await openHotel();
    const officer = await hire("HR");
    const lead = await hire("FD", "lead");
    const { personId } = await hire("RSV", "clerk");
    await owner.do("people.setLevel", { personId: lead.personId, level: "Manager" });
    const block = (screen: string, isBlocked: boolean) => ({ personId, screen, isBlocked });

    await lead.desk.do("people.blockScreen", block("folio", true));
    await lead.desk.do("people.blockScreen", block("folio", false));
    for (const { desk } of [{ desk: owner }, officer]) {
      await lead.desk.do("people.blockScreen", block("folio", true));
      await desk.do("people.blockScreen", block("folio", true));
      await lead.desk.do("people.blockScreen", block("folio", true));
      assert.equal(await lead.desk.refused("people.blockScreen", block("folio", false)), "NOT_YOURS");
      await desk.do("people.blockScreen", block("folio", false));
    }
  });

  test("of two managers who remove each other at once, one stays", async () => {
    const { server, owner, ownerId, hire } = await openHotel();
    const second = await hire("MGT", "second");
    const answers = await Promise.all([
      owner.send("people.setRole", { personId: second.personId, role: "HK" }),
      second.desk.send("people.setRole", { personId: ownerId, role: "HK" }),
    ]);
    assert.equal(answers.filter(({ status }) => status === 200).length, 1);
    assert.equal(server.db.prepare("SELECT count(*) FROM users WHERE role = 'MGT'").pluck().get(), 1);
  });

  test("whoever has left is signed out, stays out, and cannot be changed any more", async () => {
    const { server, owner, resetCode, ownerId, hire } = await openHotel();
    const { desk, personId, username, password } = await hire("FD");
    const officer = await hire("HR");
    const leave = { personId, lastDay: "2026-01-31", reason: "Moved" };
    assert.equal(await officer.desk.refused("people.markLeft", { ...leave, reason: " " }), "INVALID_INPUT");
    assert.equal(await officer.desk.refused("people.markLeft", { ...leave, lastDay: "2026-02-30" }), "INVALID_INPUT");
    assert.equal(await officer.desk.refused("people.markLeft", { ...leave, lastDay: "2999-01-01" }), "TOO_FAR_AHEAD");
    assert.equal(await officer.desk.refused("people.markLeft", { ...leave, personId: officer.personId }), "NOT_YOURS");
    await officer.desk.do("people.markLeft", leave);
    assert.equal((await desk.read("people/me")).status, 401);
    assert.equal((await desk.signIn(username, password)).body.error.message, "This account is closed.");
    assert.equal((await desk.signIn(username, "wrong")).body.error.code, "WRONG_PASSWORD", "only their own password tells");
    assert.equal((await person({ owner }, personId)).account.status, "Closed");
    for (const name of ["people.resetPassword", "people.unlockUsername"]) assert.equal(await owner.refused(name, { personId }), "NO_SUCH_PERSON");

    const second = await hire("MGT", "second");
    // Whatever marks someone as left, their session is worth nothing from then on.
    server.db.prepare("UPDATE staff SET left_on = '2026-01-31' WHERE id = ?").run(officer.personId);
    assert.equal((await officer.desk.read("people/me")).status, 401);
    await second.desk.do("people.markLeft", { ...leave, personId: ownerId });
    const reset = { username: OWNER.username, code: resetCode, password: "forgotten-1-new" };
    assert.equal(await new Browser(server).refused("people.useResetCode", reset), "WRONG_PASSWORD");
  });
});

test("no way leads to more access for oneself", async () => {
  const { server, owner, ownerId, hire } = await openHotel();
  const people = [await hire("IT"), await hire("HR"), await hire("FD")];
  await owner.do("people.setLevel", { personId: people[2]!.personId, level: "Manager" });
  for (const { personId } of people) await owner.do("people.blockScreen", { personId, screen: "inbox", isBlocked: true });
  // Even with every screen open that decides about access.
  for (const role of ["IT", "HR", "FD"]) {
    for (const department of ["hr", "properties-settings", "it-system"]) await owner.do("people.setRoleDepartment", { role, department, isOpen: true });
  }
  for (const { desk, personId } of people) {
    const before = (await desk.read("people/me")).body;
    const tries: [string, object][] = [
      ["people.setRole", { personId, role: "MGT" }],
      ["people.setLevel", { personId, level: "Manager" }],
      ["people.blockScreen", { personId, screen: "inbox", isBlocked: false }],
      ["people.setRoleDepartment", { role: before.role, department: "finance", isOpen: true }],
      ["people.setRoleScreen", { role: before.role, screen: "inbox", isOpen: true }],
      ["people.resetPassword", { personId: ownerId }],
      ["people.setRole", { personId: ownerId, role: "HK" }],
      ["setup.setDepartments", { version: 1, departments: ["finance"] }],
      ["settings.setHotelName", { version: 1, name: "Mine" }],
    ];
    for (const [name, input] of tries) assert.equal(await desk.refused(name, input), "NOT_YOURS", `${before.role} ${name}`);
    assert.deepEqual((await desk.read("people/me")).body, before);
  }
  assert.equal(countRows(server.db, "owner_reset_codes"), 1);
});

test("each change is in the audit log with who and what, and no secret is in any table", async () => {
  const { server, owner, ownerId, resetCode, hire } = await openHotel();
  const { personId, password } = await hire("FD");
  const { temporaryPassword } = await owner.do("people.resetPassword", { personId });
  const { newCode } = await owner.do("people.makeResetCode", { password: OWNER.password });
  await owner.do("people.setLevel", { personId, level: "Supervisor" });
  await owner.do("people.blockScreen", { personId, screen: "folio", isBlocked: true });
  await owner.do("people.setRoleScreen", { role: "FD", screen: "folio", isOpen: false });
  await owner.do("it.registerDevice", { name: "Front desk 1" });
  await owner.do("people.markLeft", { personId, lastDay: "2026-01-31", reason: "Moved" });
  await owner.do("people.signOut");

  const lines = server.db.prepare("SELECT command, person_id AS who, record_id AS what, before, after FROM audit_log ORDER BY n").all() as Record<string, string>[];
  assert.deepEqual(lines.map(({ command, who, what }) => [command, who === ownerId ? "owner" : who === personId ? "clerk" : who, what === personId]), [
    ["server.newEpoch", null, false],
    ["setup.createOwner", "owner", false],
    ["people.createUser", "owner", true],
    ["people.signIn", "clerk", true],
    ["people.changePassword", "clerk", true],
    ["people.resetPassword", "owner", true],
    ["people.makeResetCode", "owner", false],
    ["people.setLevel", "owner", true],
    ["people.blockScreen", "owner", true],
    ["people.setRoleScreen", "owner", false],
    ["it.registerDevice", "owner", false],
    ["people.markLeft", "owner", true],
    ["people.signOut", "owner", false],
  ]);
  const level = lines.find(({ command }) => command === "people.setLevel")!;
  assert.deepEqual([JSON.parse(level.before!).level, JSON.parse(level.after!).level], ["Staff", "Supervisor"]);

  const secrets = [password, OWNER.password, temporaryPassword, resetCode, newCode, "$argon2", owner.cookies.get("hms_device")];
  const ownHashes: Record<string, string> = { users: "password_hash", owner_reset_codes: "code_hash" };
  for (const table of server.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all() as string[]) {
    const rows = server.db.prepare(`SELECT * FROM ${table}`).all() as Record<string, unknown>[];
    for (const row of rows) delete row[ownHashes[table] ?? ""];
    for (const secret of secrets) assert.ok(!JSON.stringify(rows).includes(secret!), `${secret} is in ${table}`);
  }
  const again = new Browser(server);
  await again.signIn(OWNER.username, OWNER.password);
  const seen = JSON.stringify([(await again.read("people/staff")).body, (await again.read("people/me")).body]);
  assert.doesNotMatch(seen, /argon2|hash|token/i);
});

test("the list of roles has the declared shape", async () => {
  const { owner } = await openHotel();
  const { body } = await owner.read("people/roles");
  assert.deepEqual(roles.result.parse(body), body);
  assert.equal(body.departmentsOn.length, 13);
});
