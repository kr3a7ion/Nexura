import assert from "node:assert/strict";
import { devices } from "@hms/contract/it/devices";
import { DEPARTMENT_IDS, ROLE_CODES } from "@hms/contract/people/departments";
import { describe, test } from "vitest";
import { Browser, openHotel, OWNER } from "./hotel.ts";
import { quickParts } from "./testParts.ts";

type Stream = Awaited<ReturnType<Browser["listen"]>>;

/** Reads until the server ends the stream, and returns what it still said. */
async function untilEnd(stream: Stream): Promise<string[]> {
  const events = [];
  for (let message = await stream.nextOfAny(); message; message = await stream.nextOfAny()) events.push(message.event);
  return events;
}

const screensOf = async (desk: Browser) => (await desk.read("people/me")).body.screens as string[];

test("the database starts with every role and department the contract names", async () => {
  const { server } = await openHotel();
  assert.deepEqual(server.db.prepare("SELECT id FROM roles").pluck().all().sort(), [...ROLE_CODES].sort());
  assert.deepEqual(server.db.prepare("SELECT id FROM departments").pluck().all().sort(), [...DEPARTMENT_IDS].sort());
});

describe("what a role opens", () => {
  test("a manager gives and takes departments and screens, and it works at once", async () => {
    const { owner, hire } = await openHotel();
    const { desk } = await hire("HK");
    const start = await screensOf(desk);
    assert.ok(start.includes("hk-board") && start.includes("my-preferences") && !start.includes("rp-daily"));

    await owner.do("people.setRoleDepartment", { role: "HK", department: "reports", isOpen: true });
    assert.ok((await screensOf(desk)).includes("rp-daily"));
    await owner.do("people.setRoleDepartment", { role: "HK", department: "reports", isOpen: false });
    assert.deepEqual(await screensOf(desk), start);

    // In two departments, and open to all: closed for the role, it is closed everywhere.
    for (const screen of ["fault-reports", "my-store-requests"]) {
      await owner.do("people.setRoleScreen", { role: "HK", screen, isOpen: false });
      await owner.do("people.setRoleScreen", { role: "HK", screen, isOpen: false });
      assert.ok(!(await screensOf(desk)).includes(screen));
      await owner.do("people.setRoleScreen", { role: "HK", screen, isOpen: true });
    }
    assert.deepEqual(await screensOf(desk), start);

    await owner.do("people.setRoleDepartment", { role: "HK", department: "housekeeping", isOpen: false });
    assert.ok(!(await screensOf(desk)).includes("hk-board"));
    const { roles } = (await owner.read("people/roles")).body;
    assert.deepEqual(roles.find(({ role }: any) => role === "HK"), { role: "HK", departments: ["communications"], closedScreens: [] });
  });

  test("a person's own blocks close more, and never open anything", async () => {
    const { owner, hire } = await openHotel();
    const one = await hire("HK", "one");
    const two = await hire("HK", "two");
    const block = (screen: string, isBlocked: boolean) => owner.do("people.blockScreen", { personId: one.personId, screen, isBlocked });
    await block("hk-board", true);
    assert.ok(!(await screensOf(one.desk)).includes("hk-board"));
    assert.ok((await screensOf(two.desk)).includes("hk-board"));
    await block("night-audit", false);
    assert.ok(!(await screensOf(one.desk)).includes("night-audit"));
    await block("hk-board", false);
    assert.deepEqual(await screensOf(one.desk), await screensOf(two.desk));
    assert.equal(await owner.refused("people.blockScreen", { personId: one.personId, screen: "no-such-screen", isBlocked: true }), "INVALID_INPUT");
  });

  test("managers open everything, and nobody can take that away", async () => {
    const { owner, ownerId, hire } = await openHotel();
    const second = await hire("MGT", "second");
    assert.equal(await owner.refused("people.setRoleScreen", { role: "MGT", screen: "settings-roles", isOpen: false }), "ALWAYS_OPEN");
    assert.equal(await owner.refused("people.setRoleDepartment", { role: "MGT", department: "hr", isOpen: false }), "ALWAYS_OPEN");
    await second.desk.do("people.blockScreen", { personId: ownerId, screen: "settings-roles", isBlocked: true });
    assert.ok((await screensOf(owner)).includes("settings-roles"));
    await owner.do("people.setRoleScreen", { role: "HK", screen: "hk-board", isOpen: false });
  });
});

describe("changes reach open screens at once", () => {
  test("taking a screen away stops its commands and its events, and tells the person's screens", async () => {
    const parts = { ...quickParts, topics: { ...quickParts.topics, staff: ["staff-directory"] } };
    const { server, owner, hire } = await openHotel(parts);
    const officer = await hire("HR");
    const { personId } = await hire("HK");
    const stream = await officer.desk.listen();
    assert.equal((await stream.nextOfAny())!.event, "reload");
    const setLevel = (desk: Browser, level: string) => desk.send("people.setLevel", { personId, level });

    assert.equal((await setLevel(officer.desk, "Supervisor")).status, 200);
    assert.deepEqual([(await stream.nextOfAny())!.data.topic], ["staff"]);

    await owner.do("people.setRoleScreen", { role: "HR", screen: "staff-directory", isOpen: false });
    await owner.do("people.setRoleScreen", { role: "HR", screen: "department-levels", isOpen: false });
    assert.equal((await setLevel(officer.desk, "Staff")).body.error.code, "NOT_ALLOWED");
    assert.equal((await setLevel(owner, "Staff")).status, 200);
    await owner.do("people.setRoleScreen", { role: "HR", screen: "staff-directory", isOpen: true });
    const { version } = server.db.prepare("SELECT version FROM hotel").get() as { version: number };
    await owner.do("settings.setHotelName", { version, name: "Last" });

    const heard = [];
    for (let message = await stream.nextOfAny(); message!.data.topic !== "hotel"; message = await stream.nextOfAny()) {
      heard.push(message!.event === "access" ? "access" : message!.data.topic);
    }
    // One for each of the three changes. Events about roles are for whoever opens Staff accounts, as HR still does.
    assert.deepEqual(heard, ["access", "roles", "access", "roles", "access", "roles"], "and nothing about the staff list in between");
  });

  test("nobody else's screens are told, and a level counts as access too", async () => {
    const { owner, hire } = await openHotel();
    const one = await hire("HK", "one");
    const two = await hire("RT", "two");
    const streams = [await one.desk.listen(), await two.desk.listen()];
    for (const stream of streams) await stream.nextOfAny();
    await owner.do("people.setLevel", { personId: one.personId, level: "Supervisor" });
    assert.equal((await streams[0]!.nextOfAny())!.event, "access");
    assert.equal((await streams[1]!.nextOfAny())!.data.topic, "staff");
  });

  test("a screen that was away is told to ask again what it may open", async () => {
    const { owner } = await openHotel();
    const stream = await owner.listen();
    const { id } = (await stream.nextOfAny())!;
    stream.cut();
    await owner.do("settings.setHotelName", { version: 1, name: "While away" });
    const again = await owner.listen(id);
    assert.equal((await again.nextOfAny())!.event, "access");
    assert.equal((await again.nextOfAny())!.data.record, "hotel");
  });

  test.each(["left", "password reset", "new password elsewhere", "reset code", "signed out", "device removed"])(
    "a live stream ends at once: %s",
    async (how) => {
      const hotel = await openHotel({ ...quickParts, heartbeatMs: 10 * 60_000 });
      const { server, owner, ownerId, resetCode } = hotel;
      const second = await hotel.hire("MGT", "second");
      const desk = new Browser(server);
      await desk.signIn(OWNER.username, OWNER.password);
      const { deviceId } = await desk.do("it.registerDevice", { name: "Desk" });
      const stream = await desk.listen();
      const other = await second.desk.listen();
      await stream.nextOfAny();
      await other.nextOfAny();

      const ending: Record<string, () => Promise<unknown>> = {
        left: () => second.desk.do("people.markLeft", { personId: ownerId, lastDay: "2026-01-31", reason: "Sold" }),
        "password reset": () => second.desk.do("people.resetPassword", { personId: ownerId }),
        "new password elsewhere": () => owner.do("people.changePassword", { current: OWNER.password, next: "another-1-now" }),
        "reset code": () => new Browser(server).do("people.useResetCode", { username: OWNER.username, code: resetCode, password: "another-1-now" }),
        "signed out": () => desk.do("people.signOut"),
        "device removed": () => second.desk.do("it.removeDevice", { deviceId }),
      };
      await ending[how]!();
      // The next heartbeat is ten minutes away, so it is not what ends it.
      assert.deepEqual(await untilEnd(stream), []);
      assert.equal((await desk.read("people/me")).status, 401);
      await second.desk.do("settings.setHotelName", { version: 1, name: "Still here" });
      let message = await other.next();
      while (message!.data.topic !== "hotel") message = await other.next();
    },
  );

  test("one person has at most ten streams, and one that closes makes room", async () => {
    const { server, owner, hire } = await openHotel();
    const other = await hire("HK");
    const streams = [];
    for (let i = 0; i < 10; i++) {
      const stream = await owner.listen();
      await stream.nextOfAny();
      streams.push(stream);
    }
    const eleventh = async () => (await fetch(`${server.url}/v1/live`, { headers: owner.headers() })).status;
    assert.equal(await eleventh(), 429);
    await other.desk.listen();
    streams[0]!.cut();
    const deadline = Date.now() + 5000;
    for (;;) {
      try {
        await owner.listen();
        break;
      } catch (err) {
        if (Date.now() > deadline) throw err;
      }
    }
    assert.equal(await eleventh(), 429);
  });
});

describe("devices", () => {
  test("IT registers the browser it sits at, by a name of its own", async () => {
    const { server, owner, hire } = await openHotel();
    const it = await hire("IT");
    const clerk = await hire("FD");
    assert.equal(await clerk.desk.refused("it.registerDevice", { name: "Mine" }), "NOT_ALLOWED");
    const { deviceId } = await it.desk.do("it.registerDevice", { name: "Front desk 1" });
    assert.match(it.desk.setCookies[0]!, /^hms_device=[\w-]{43}; Max-Age=34560000; .*HttpOnly; SameSite=Strict$/);
    assert.equal(await it.desk.refused("it.registerDevice", { name: "Another" }), "ALREADY_REGISTERED");
    assert.equal(await owner.refused("it.registerDevice", { name: "FRONT DESK 1" }), "NAME_TAKEN");
    assert.deepEqual((await it.desk.read("people/me")).body.device, { id: deviceId, name: "Front desk 1" });

    // The next person at the same desk is on the same device.
    await it.desk.do("people.signOut");
    await it.desk.signIn(clerk.username, clerk.password);
    assert.equal((await it.desk.read("people/me")).body.device.id, deviceId);
    const line = server.db.prepare("SELECT device_id FROM audit_log ORDER BY n DESC").pluck().get();
    assert.equal(line, deviceId);
    const { body } = await owner.read("it/devices");
    assert.deepEqual(devices.result.parse(body), body);
    assert.deepEqual(body.items.map(({ id, isThisOne }: any) => [id, isThisOne]), [[deviceId, false]]);
  });

  test("a removed device signs everyone out, is no device any more, and frees its name", async () => {
    const { server, owner, hire } = await openHotel();
    const it = await hire("IT");
    const { deviceId } = await owner.do("it.registerDevice", { name: "Lost tablet" });
    await it.desk.do("it.removeDevice", { deviceId });
    assert.equal(server.db.prepare("SELECT count(*) FROM sessions WHERE device_id = ?").pluck().get(deviceId), 0);
    assert.equal((await owner.read("people/me")).status, 401);
    assert.equal(await it.desk.refused("it.removeDevice", { deviceId }), "NO_SUCH_DEVICE");
    await owner.signIn(OWNER.username, OWNER.password);
    assert.equal((await owner.read("people/me")).body.device, null);
    await owner.do("it.registerDevice", { name: "Lost tablet" });
  });
});
