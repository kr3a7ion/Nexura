// Which device guests sign on, and the tablet of a desk.
import assert from "node:assert/strict";
import { commands } from "@hms/contract/commands";
import { pathOf } from "@hms/contract/read";
import { reads } from "@hms/contract/reads";
import { test } from "vitest";
import { Browser, OWNER } from "./hotel.ts";
import { openForSigning } from "./signHotel.ts";
import { at } from "./stayHotel.ts";

test("a code pairs one tablet with its desk, once, within five minutes", async () => {
  const { server, db, owner, desk, deskId, makeCode, shown } = await openForSigning();
  assert.equal(await desk.refused("signature.makePairCode", { deskId }), "NOT_ALLOWED");
  assert.equal(await owner.refused("signature.makePairCode", { deskId: "no-desk" }), "NO_SUCH_DEVICE");

  await owner.do("people.setRoleDepartment", { role: "FD", department: "it-system", isOpen: true });
  for (const name of ["makePairCode", "unpairTablet"]) assert.equal(await desk.refused(`signature.${name}`, { deskId }), "NOT_YOURS", "opening the screen is not enough");

  const first = await makeCode(deskId);
  assert.match(first, /^[A-HJ-NP-Z2-9]{8}$/);
  const code = await makeCode(deskId);
  const tablet = new Browser(server);
  assert.equal(await tablet.refused("signature.pairTablet", { code: first }), "WRONG_CODE", "a newer code ended it");
  at(0, "15:05");
  assert.equal(await tablet.refused("signature.pairTablet", { code }), "CODE_ENDED");
  const last = await makeCode(deskId);
  at(0, "15:09");
  const key = { "idempotency-key": "one-press-of-pair" };
  const paired = await tablet.send("signature.pairTablet", { code: ` ${last.toLowerCase()} ` }, key);
  assert.deepEqual(paired.body, { desk: "Reception 1", hotel: "Palm View Lodge" });
  assert.match(tablet.setCookies.join(), /^hms_tablet=[^;]{20,};.*HttpOnly.*SameSite=Strict/i);
  assert.equal(await shown(tablet), null);
  assert.equal(await new Browser(server).refused("signature.pairTablet", { code: last }), "WRONG_CODE", "it was used");
  assert.equal((await new Browser(server).send("signature.pairTablet", { code: last }, key)).body.error.code, "ALREADY_DONE", "the token is told once");

  const saved = JSON.stringify(["sign_desks", "sign_tablets", "audit_log", "idempotency_keys", "events", "outbox"].map((table) => db.prepare(`SELECT * FROM ${table}`).all()));
  for (const secret of [first, code, last, tablet.cookies.get("hms_tablet")!]) assert.ok(!saved.includes(secret));
});

test("whoever was signed in on a tablet is signed out when it is paired", async () => {
  const { server, deskId, makeCode, shown } = await openForSigning();
  const tablet = new Browser(server);
  await tablet.signIn(OWNER.username, OWNER.password);
  const code = await makeCode(deskId);
  const before = tablet.headers().cookie!;
  const { next } = await tablet.listen();
  await next();
  await tablet.do("signature.pairTablet", { code });
  assert.deepEqual([...tablet.cookies.keys()], ["hms_tablet"]);
  assert.equal(await shown(tablet), null);
  while (await next()); // until the stream ends
  const copied = await fetch(`${server.url}/v1/people/staff`, { headers: { cookie: before } });
  assert.equal(copied.status, 401, "nor is the old cookie worth anything");
});

test("after ten wrong codes in a minute no code is looked at, until the minute is over", async () => {
  const { server, deskId, makeCode } = await openForSigning();
  const code = await makeCode(deskId);
  const thief = new Browser(server);
  for (let i = 0; i < 10; i++) assert.equal(await thief.refused("signature.pairTablet", { code: "AAAAAAAA" }), "WRONG_CODE");
  assert.equal(await new Browser(server).refused("signature.pairTablet", { code }), "TOO_MANY_TRIES");
  at(0, "15:01");
  await new Browser(server).do("signature.pairTablet", { code });
});

test("a tablet opens nothing but its card, and nobody else can use what is for tablets", async () => {
  const { tablet, owner } = await openForSigning();
  for (const { name, screens } of commands) {
    if (screens === "public" || screens === "server computer") continue;
    if (screens === "tablet") assert.equal(await owner.refused(name), "NOT_PAIRED");
    else assert.equal(await tablet.refused(name), "NOT_SIGNED_IN", name);
  }
  for (const read of reads) {
    if (read.screens === "public" || read.screens === "server computer") continue;
    if (read.screens === "tablet") assert.equal((await owner.read(pathOf(read).slice(4))).body.error.code, "NOT_PAIRED");
    else assert.equal((await tablet.read(pathOf(read).slice(4))).status, 401, read.name);
  }
  assert.equal((await tablet.read("live")).body.error.code, "NOT_SIGNED_IN");
  assert.equal((await owner.read("live/tablet")).body.error.code, "NOT_PAIRED");
});

test("a tablet that is lost, replaced, or whose desk is removed stops at once, and its card is taken back", async () => {
  const { db, owner, desk, deskId, tablet, pair, reserve, arriving, cardFor, atDeskNow, shown } = await openForSigning();
  await owner.do("signature.setDeskSigning", { deskId, signsOn: "tablet" });
  const form = arriving((await reserve()).bookingId);
  /** Each way ends the stream, the token and the card. */
  async function endsWith(device: Browser, end: () => Promise<unknown>) {
    const { requestId } = await desk.do("signature.askToSign", cardFor(form));
    const { next } = await device.listen(undefined, "live/tablet");
    assert.equal((await next())!.event, "reload");
    const from = performance.now();
    await end();
    while (await next()); // until the stream ends
    assert.ok(performance.now() - from < 5000, "it did not wait for the next heartbeat");
    assert.equal((await device.read("signature/tablet")).status, 401);
    assert.equal(await device.refused("signature.reportShown", { requestId }), "NOT_PAIRED");
    assert.deepEqual(db.prepare("SELECT state, sealed_card FROM sign_requests WHERE id = ?").raw().get(requestId), ["cancelled", null]);
  }
  let second!: Browser;
  await endsWith(tablet, async () => { second = await pair(deskId); });
  assert.equal(await shown(second), null, "the new one does not get the old card");
  await endsWith(second, () => owner.do("signature.unpairTablet", { deskId }));
  const { signsOn, tablet: none } = await atDeskNow();
  assert.deepEqual([signsOn, none], ["screen", null], "guests sign on the desk's own screen now");
  assert.equal(await owner.refused("signature.unpairTablet", { deskId }), "NO_TABLET");
  assert.equal(await desk.refused("signature.askToSign", cardFor(form)), "NO_TABLET");

  const third = await pair(deskId);
  await owner.do("signature.makePairCode", { deskId });
  await endsWith(third, () => owner.do("it.removeDevice", { deviceId: deskId }));
  assert.equal(db.prepare("SELECT count(*) FROM sign_desks WHERE code_hash IS NOT NULL").pluck().get(), 0, "nor can another be paired with it");
  assert.deepEqual(db.prepare("SELECT name FROM sign_tablets ORDER BY rowid").pluck().all(), ["Reception 1 tablet", "Reception 1 tablet 2", "Reception 1 tablet 3"], "each keeps its name");
});

test("IT chooses where each desk's guests sign, and everyone sees whether the tablet is on", async () => {
  const { owner, desk, deskId, tablet, addDesk, atDeskNow } = await openForSigning();
  const { deskId: other } = await addDesk("Reception 2");
  const set = (id: string, signsOn: string) => owner.refused("signature.setDeskSigning", { deskId: id, signsOn });
  assert.deepEqual([await set(other, "tablet"), await set(deskId, "pad"), await desk.refused("signature.setDeskSigning", { deskId, signsOn: "screen" })], ["NO_TABLET", "PAD_NOT_READY", "NOT_ALLOWED"]);
  await owner.do("signature.setDeskSigning", { deskId, signsOn: "tablet" });
  const pairedAt = Date.now();
  await tablet.read("signature/tablet?battery=18");
  const { desk: name, signsOn, tablet: seen } = await atDeskNow();
  assert.deepEqual([name, signsOn, seen], [{ deskId, name: "Reception 1" }, "tablet", { name: "Reception 1 tablet", pairedAt, isSilent: false, battery: 18 }]);
  at(0, "15:01");
  assert.equal((await atDeskNow()).tablet.isSilent, true);
  const { items } = (await owner.read("signature/desks")).body;
  assert.deepEqual(items.map((each: any) => [each.name, each.signsOn, each.tablet?.battery]), [["Reception 1", "tablet", 18], ["Reception 2", "screen", undefined]]);
  await tablet.read("signature/tablet");
  assert.equal((await atDeskNow()).tablet.isSilent, false);
});
