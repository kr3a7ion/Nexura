// The guest signs the registration card.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { SIGN_BOX, SignCard, submitSignature } from "@hms/contract/signature/signing";
import { test } from "vitest";
import { VAT } from "./groupHotel.ts";
import { GUEST } from "./propertyHotel.ts";
import { openForSigning, PATH } from "./signHotel.ts";
import { at, ID_CARD } from "./stayHotel.ts";
import { countRows } from "./testServer.ts";

const NIGHT = VAT(3_500_000);
const sha256 = (text: string) => crypto.createHash("sha256").update(text).digest("hex");

test("the card goes to the tablet and the signature comes back, and both sides hear of each step", async () => {
  const { db, reserve, night, arriving, desk, deskId, tablet, cardFor, shown, atDeskNow, run, front, see } = await openForSigning();
  const { bookingId } = await reserve({ nights: 2 });
  const form = arriving(bookingId);
  const [deskHears, tabletHears] = [await desk.listen(), await tablet.listen(undefined, "live/tablet")];
  for (const { next } of [deskHears, tabletHears]) assert.equal((await next())!.event, "reload");
  /** The next news of the desk, told to both. */
  const told = async () => {
    const toTablet = await tabletHears.next();
    let toDesk = await deskHears.next();
    while (toDesk!.data.record !== "signDesk") toDesk = await deskHears.next();
    assert.deepEqual(toDesk!.data, toTablet!.data);
    assert.deepEqual([toTablet!.data.topic, toTablet!.data.id], ["signing", deskId]);
    return Object.keys(toTablet!.data).sort().join();
  };

  const { requestId, cardHash, card, until } = await desk.do("signature.askToSign", cardFor(form));
  assert.equal(await told(), "at,epoch,id,record,seq,topic,version", "no names");
  assert.equal(until, Date.now() + 600_000);
  const request = (await shown())!;
  assert.deepEqual(request, { id: requestId, card, cardHash, until });
  assert.equal(cardHash, sha256(card));
  const { blind, ...read } = SignCard.parse(JSON.parse(card));
  assert.ok(blind.length >= 20);
  assert.ok(!card.includes(ID_CARD.number), "the guest's record has the whole number, and the card does not");
  assert.deepEqual(read, {
    template: 1, hotel: "Palm View Lodge", guest: GUEST.name, phone: GUEST.phone, idType: "NIN", idLastFour: "6789", adults: 1, children: 0,
    room: "101", type: "Standard", floor: 1, from: night(0), to: night(2), nights: 2, nightlyKobo: 3_500_000, totalKobo: NIGHT * 2, leavesBy: "11:00",
    terms: ["Pay all charges for this stay.", "Leave by 11:00 on 26 June.", "Pay for any damage I cause to hotel property."],
  });
  assert.equal((await atDeskNow()).request.state, "sent");
  await tablet.do("signature.reportShown", { requestId });
  await told();
  assert.equal((await atDeskNow()).request.state, "reading");

  const signed = { requestId, cardHash, drawing: PATH };
  assert.equal(await tablet.refused("signature.submitSignature", { ...signed, cardHash: sha256("another card") }), "WRONG_CARD");
  const { signatureId } = await tablet.do("signature.submitSignature", signed);
  // The answer was lost, and the tablet sends it again. The first one counts.
  assert.deepEqual(await tablet.do("signature.submitSignature", { ...signed, drawing: `${PATH}L90 100` }), { signatureId });
  assert.equal(countRows(db, "signatures"), 1);
  await told();
  const now = (await atDeskNow()).request;
  assert.deepEqual([now.state, now.signature], ["signed", { id: signatureId, drawing: PATH, signedAt: Date.now() }]);
  assert.equal(await shown(), null, "the tablet keeps nothing of the guest");
  assert.equal(db.prepare("SELECT count(*) FROM sign_requests WHERE sealed_card IS NOT NULL").pluck().get(), 0);

  await desk.do("frontOffice.checkIn", { ...form, signature: { signatureId } });
  const kept = await front.do("signature.showCard", { bookingId });
  const { payments: _, ...shownNow } = kept;
  assert.deepEqual(shownNow, {
    method: "tablet", drawing: PATH, card, cardHash, askedAt: Date.now(), shownAt: Date.now(), signedAt: Date.now(), takenBy: "Person amaka",
    desk: "Reception 1", tablet: "Reception 1 tablet", changed: null,
  });
  assert.equal(see(bookingId).signedOn, "tablet");
  const again = arriving((await reserve({ nights: 1 })).bookingId, { room: "102" });
  assert.throws(() => run("frontOffice.checkIn", { ...again, signature: { signatureId } }), { code: "NO_SUCH_SIGNATURE" }, "a signature is for one stay");
});

test("a desk has one card out at a time, and another desk, its tablet and its people have no part in it", async () => {
  const { db, reserve, arriving, desk, deskId, tablet, addDesk, pair, cardFor, shown, atDeskNow } = await openForSigning();
  const { desk: other, deskId: otherId } = await addDesk("Reception 2");
  const otherTablet = await pair(otherId);
  const form = arriving((await reserve()).bookingId);
  const first = await desk.do("signature.askToSign", cardFor(form));
  const { next } = await otherTablet.listen(undefined, "live/tablet");
  await next();
  const second = await desk.do("signature.askToSign", cardFor(form));
  assert.equal((await shown())!.id, second.requestId);
  const answer = ({ requestId, cardHash }: typeof first) => ({ requestId, cardHash, drawing: PATH });
  assert.equal(await tablet.refused("signature.submitSignature", answer(first)), "REQUEST_ENDED");
  assert.equal(await shown(otherTablet), null);
  assert.equal(await otherTablet.refused("signature.submitSignature", answer(second)), "REQUEST_ENDED");
  assert.equal(await otherTablet.refused("signature.reportShown", { requestId: second.requestId }), "REQUEST_ENDED");
  assert.equal(await other.refused("signature.cancelSigning", { requestId: second.requestId }), "NO_SUCH_REQUEST");
  assert.equal((await atDeskNow(other)).request, null);
  await desk.do("signature.cancelSigning", { requestId: first.requestId });
  assert.equal((await atDeskNow()).request.state, "sent", "the newer card is still out");

  const theirs = await other.do("signature.askToSign", cardFor(form));
  assert.equal((await next())!.data.id, otherId, "it heard nothing of the first desk");
  await desk.do("signature.cancelSigning", { requestId: second.requestId });
  assert.deepEqual([await shown(), (await shown(otherTablet))!.id], [null, theirs.requestId]);
  assert.equal(await tablet.refused("signature.submitSignature", answer(second)), "REQUEST_ENDED");
  assert.throws(() => db.prepare("UPDATE sign_requests SET state = 'sent', sealed_card = x'00' WHERE desk_id = ?").run(deskId), /UNIQUE/);
});

test("after ten minutes a card is taken back, and after a day nothing is left that no check-in used", async () => {
  const { db, reserve, arriving, desk, tablet, cardFor, shown, atDeskNow, sign, tick, run, night } = await openForSigning();
  const { bookingId: tomorrow } = await reserve({ arrival: night(1) });
  const form = arriving((await reserve()).bookingId);
  const { requestId, cardHash } = await desk.do("signature.askToSign", cardFor(form));
  at(0, "15:10");
  assert.equal(await tablet.refused("signature.submitSignature", { requestId, cardHash, drawing: PATH }), "REQUEST_ENDED");
  assert.deepEqual([await shown(), (await atDeskNow()).request.state], [null, "ended"]);
  const states = () => db.prepare("SELECT state, sealed_card IS NULL FROM sign_requests ORDER BY rowid").raw().all();
  await tick();
  assert.deepEqual(states(), [["ended", 1]], "the guest's details are gone");

  await desk.do("signature.askToSign", cardFor(form));
  const signatureId = await sign();
  assert.equal(db.prepare("SELECT shown_at FROM signatures").pluck().get(), null, "the tablet never said that it showed the card");
  await tick();
  assert.deepEqual([countRows(db, "signatures"), countRows(db, "sign_requests")], [1, 2]);
  at(1, "15:10");
  const nextDay = arriving(tomorrow, { room: "102" });
  assert.throws(() => run("frontOffice.checkIn", { ...nextDay, signature: { signatureId } }), { code: "NO_SUCH_SIGNATURE" }, "also before the cleaning");
  at(1, "15:11");
  await tick();
  assert.deepEqual([countRows(db, "signatures"), countRows(db, "sign_requests")], [0, 0]);
  at(0, "15:12");
  assert.throws(() => run("frontOffice.checkIn", { ...form, signature: { signatureId } }), { code: "NO_SUCH_SIGNATURE" });
});

test("only a plain line in the box is taken for a signature", () => {
  const id = { requestId: "r", cardHash: "0".repeat(64) };
  const parsed = (signed: object) => submitSignature.input.safeParse({ ...id, ...signed });
  assert.equal(parsed({ drawing: PATH }).success, true);
  const bad = [
    "", "M10 20", "M1 1L2 2L3 3", "L1 1L2 2L3 3L4 4", `${PATH}Z`, `${PATH}"/><script>alert(1)</script>`, `${PATH} url(x)`, "M1,1L2,2L3,3L4,4", "M1e3 1L2 2L3 3L4 4",
    "M9 9L9 9L9 9L9 9L9 9", "M-1 5L-2 5L-3 5L-4 5", "M10 20\nL1 1L2 2L3 3", `M1 1${"L100 100".repeat(8000)}`,
  ];
  for (const drawing of bad) assert.equal(parsed({ drawing }).success, false, drawing.slice(0, 60));
  assert.equal(parsed({}).success, false);
  const outside = parsed({ drawing: "M-20 9999L10 20L601 191L700 -1" }).data!;
  assert.equal(outside.drawing, `M0 ${SIGN_BOX.height}L10 20L600 190L600 0`);
});

test("a change of the room, the rate, the guest or the hotel's terms after signing asks for a new signature", async () => {
  const { server, reserve, arriving, owner, desk, cardFor, sign, run, read, see } = await openForSigning();
  const { bookingId } = await reserve();
  const form = arriving(bookingId);
  assert.equal(await desk.refused("signature.askToSign", { ...cardFor(form), totalKobo: form.totalKobo - 1 }), "PRICE_CHANGED");
  await desk.do("signature.askToSign", cardFor(form));
  const signature = { signatureId: await sign() };
  const stale = (changes: object) => assert.throws(() => run("frontOffice.checkIn", { ...form, ...changes, signature }), { code: "SIGNATURE_STALE" });
  stale({ roomId: arriving(bookingId, { room: "102" }).roomId });
  stale({ children: 1 });
  stale({ guest: { ...GUEST, phone: "0809 000 0000" } });
  stale({ idCard: { ...ID_CARD, number: "70123456780" } });
  stale({ idCard: { ...ID_CARD, type: "Voter's Card" } });

  server.db.prepare("UPDATE room_nights SET rate_kobo = rate_kobo - 100000 WHERE booking_id = ?").run(bookingId);
  const cheaper = arriving(bookingId);
  assert.ok(cheaper.totalKobo < form.totalKobo);
  stale(cheaper);
  server.db.prepare("UPDATE room_nights SET rate_kobo = rate_kobo + 100000 WHERE booking_id = ?").run(bookingId);

  const { version, details } = read("settings.hotel", {});
  await owner.do("settings.setHotelDetails", { version, details: { ...details, quietHours: "10 PM to 7 AM" } });
  stale({});
  assert.equal(see(bookingId).status, "confirmed", "nothing was done");
  const { card } = await desk.do("signature.askToSign", cardFor(form));
  assert.ok(SignCard.parse(JSON.parse(card)).terms.includes("Keep quiet hours, 10 PM to 7 AM."));
  run("frontOffice.checkIn", { ...form, signature: { signatureId: await sign() } });
});

test("a walk-in signs before there is a booking, and the details typed are only on the card", async () => {
  const { db, walkingIn, desk, walkInCardFor, sign, run, see, front } = await openForSigning();
  const form = walkingIn({ nights: 2, extras: ["Breakfast"], guest: { ...GUEST, name: "Musa Bello", phone: "0803 999 1111" } });
  const totalKobo = form.totalKobo + VAT(900_000);
  const walkIn = { ...form, totalKobo, payments: [{ amountKobo: totalKobo, method: "cash" }] };
  const [bookings, guests] = [countRows(db, "bookings"), countRows(db, "guests")];
  assert.equal(await desk.refused("signature.askToSign", { ...walkInCardFor(walkIn), totalKobo: form.totalKobo - 1 }), "PRICE_CHANGED");
  assert.equal(await desk.refused("signature.askToSign", { ...walkInCardFor(walkIn), totalKobo: totalKobo + 1 }), "PRICE_CHANGED");
  assert.equal(await desk.refused("signature.askToSign", walkInCardFor({ ...walkIn, extras: ["Gold bath"] })), "NO_SUCH_EXTRA");
  const { card } = await desk.do("signature.askToSign", walkInCardFor(walkIn));
  const signatureId = await sign();
  assert.deepEqual([countRows(db, "bookings"), countRows(db, "guests")], [bookings, guests]);
  const saved = db.prepare("SELECT booking_id AS bookingId, card_hash AS cardHash FROM signatures WHERE id = ?");
  const { cardHash } = saved.get(signatureId) as { cardHash: string };
  assert.deepEqual(saved.get(signatureId), { bookingId: null, cardHash }, "no booking yet");
  assert.throws(() => run("frontOffice.walkIn", { ...walkIn, nights: 1, extras: [], totalKobo: NIGHT, payments: [], signature: { signatureId } }), { code: "SIGNATURE_STALE" });
  assert.equal(countRows(db, "bookings"), bookings);
  const { bookingId } = run("frontOffice.walkIn", { ...walkIn, signature: { signatureId } });
  assert.equal(see(bookingId).status, "in house");
  assert.deepEqual(saved.get(signatureId), { bookingId, cardHash });
  const kept = await front.do("signature.showCard", { bookingId });
  assert.deepEqual([kept.card, kept.cardHash, kept.changed], [card, cardHash, null], "the card as the guest read it");
  assert.equal(SignCard.parse(JSON.parse(card)).guest, "Musa Bello");
});

test("a guest can sign on the desk's own screen, also on a computer that is not registered", async () => {
  const { reserve, arriving, desk, front, tablet, hire, cardFor, shown, run, db } = await openForSigning();
  const form = arriving((await reserve()).bookingId);
  for (const computer of [desk, front]) {
    const { requestId, cardHash, card } = await computer.do("signature.askToSign", cardFor(form, "screen"));
    assert.equal(cardHash, sha256(card));
    const answer = { requestId, cardHash, drawing: PATH };
    assert.equal(await shown(), null);
    assert.equal(await tablet.refused("signature.submitSignature", answer), "REQUEST_ENDED", "it was not put to the tablet");
    const { desk: stranger } = await hire("FD", computer === desk ? "bisi" : "chidi");
    assert.equal(await stranger.refused("signature.signOnScreen", answer), "REQUEST_ENDED");
    const { signatureId } = await computer.do("signature.signOnScreen", answer);
    assert.deepEqual(await computer.do("signature.signOnScreen", answer), { signatureId });
    if (computer === front) run("frontOffice.checkIn", { ...form, signature: { signatureId } });
  }
  const next = cardFor(arriving((await reserve()).bookingId, { room: "102" }));
  assert.equal(await front.refused("signature.askToSign", next), "NO_TABLET");
  const forTablet = await desk.do("signature.askToSign", next);
  assert.equal(await desk.refused("signature.signOnScreen", { ...forTablet, card: undefined, until: undefined, drawing: PATH }), "REQUEST_ENDED", "the tablet has it");
  assert.deepEqual(db.prepare("SELECT method, desk_id IS NULL FROM signatures ORDER BY rowid").raw().all(), [["screen", 0], ["screen", 1]]);
});

test("a late check-out that was ordered is on the card, and a later time after signing is told apart", async () => {
  const { owner, reserve, arriving, walkingIn, desk, cardFor, walkInCardFor, sign, run, read, front, see } = await openForSigning();
  const { version, extras } = read("settings.hotel", {});
  await owner.do("settings.setExtras", { version, extras: [...extras, { name: "Late check-out", priceKobo: 1_000_000, per: "stay" }] });
  const late = { extras: ["Late check-out"], totalKobo: NIGHT + VAT(1_000_000) };
  const signedFor = async (form: object) => {
    const { card } = await desk.do("signature.askToSign", form);
    const { leavesBy, terms } = SignCard.parse(JSON.parse(card));
    assert.deepEqual([leavesBy, terms[1]], ["14:00", "Leave by 14:00 on 25 June."]);
    return { signatureId: await sign() };
  };
  const form = arriving((await reserve(late)).bookingId);
  run("frontOffice.checkIn", { ...form, signature: await signedFor(cardFor(form)) });
  const walkIn = { ...walkingIn({ room: "102" }), ...late, payments: [{ amountKobo: late.totalKobo, method: "cash" }] };
  const { bookingId } = run("frontOffice.walkIn", { ...walkIn, signature: await signedFor(walkInCardFor(walkIn)) });
  const show = async () => (await front.do("signature.showCard", { bookingId })).changed;
  assert.equal(await show(), null);
  run("frontOffice.setLateCheckout", { bookingId, version: see(bookingId).version, leavesBy: "16:00" });
  assert.equal((await show()).leavesBy, "16:00");
});

test("a charge from before the signing is in the price that was signed, and a discount after it shows", async () => {
  const { reserve, owner, charge, arriving, checkIn, own, front } = await openForSigning();
  const { bookingId } = await reserve();
  await charge(own(bookingId).id, 500_000);
  const form = arriving(bookingId);
  assert.equal(form.totalKobo, NIGHT + VAT(500_000));
  checkIn(bookingId);
  const show = async () => (await front.do("signature.showCard", { bookingId })).changed;
  assert.equal(await show(), null);
  await owner.do("finance.giveDiscount", { folioId: own(bookingId).id, amountKobo: 100_000, reason: "Cold soup" });
  assert.equal((await show()).totalKobo, own(bookingId).totalKobo);
  assert.ok(own(bookingId).totalKobo < form.totalKobo);
});

test("on paper the card is frozen at check-in, and what comes later is told apart from what was signed", async () => {
  const { reserve, arriving, run, front, checkIn, moveTo, extend, payAll, see, night } = await openForSigning();
  const { bookingId } = await reserve();
  assert.equal(await front.refused("signature.showCard", { bookingId }), "NO_SIGNATURE");
  assert.equal(see(bookingId).signedOn, null);
  assert.throws(() => run("frontOffice.checkIn", { ...arriving(bookingId), signature: undefined }), /Ask the guest to sign, or choose Paper/);
  checkIn(bookingId);
  const show = () => front.do("signature.showCard", { bookingId });
  const first = await show();
  assert.deepEqual([first.method, first.drawing, first.changed, first.cardHash, first.tablet, first.shownAt], ["paper", null, null, sha256(first.card), null, null]);
  assert.equal(see(bookingId).signedOn, "paper");
  assert.deepEqual(first.payments, [{ amountKobo: NIGHT, method: "cash", at: Date.now(), isAfterSigning: false }]);

  at(0, "18:00");
  extend(bookingId, 1);
  moveTo(bookingId, "102");
  payAll(bookingId);
  const later = await show();
  assert.deepEqual([later.card, later.cardHash], [first.card, first.cardHash]);
  assert.deepEqual(later.changed, { room: "102", to: night(2), leavesBy: "11:00", totalKobo: see(bookingId).totalKobo });
  assert.deepEqual(later.payments.map(({ isAfterSigning }: any) => isAfterSigning), [false, true]);
});

test("plain SQL can't change or remove a signature, and a card that was changed in the file is not shown", async () => {
  const { db, reserve, arriving, desk, cardFor, sign, run, front } = await openForSigning();
  const { bookingId } = await reserve();
  const form = arriving(bookingId);
  await desk.do("signature.askToSign", cardFor(form));
  const signatureId = await sign();
  const never = (sql: string) => assert.throws(() => db.prepare(sql).run(), /a signature (never changes|is never removed)/, sql);
  const columns = (db.prepare("SELECT name FROM pragma_table_info('signatures') WHERE name <> 'booking_id'").pluck().all() as string[]);
  assert.ok(columns.length > 10);
  const other = (column: string) => (column.endsWith("_at") ? 1 : column === "method" ? "'screen'" : "'x'");
  for (const column of columns) never(`UPDATE signatures SET ${column} = ${other(column)}, booking_id = '${bookingId}'`);
  run("frontOffice.checkIn", { ...form, signature: { signatureId } });
  never("UPDATE signatures SET booking_id = NULL");
  never("UPDATE signatures SET drawing = 'M0 0'");
  never("DELETE FROM signatures");
  never("INSERT OR REPLACE INTO signatures SELECT * FROM signatures");

  db.exec("DROP TRIGGER signatures_only_used_once; UPDATE signatures SET card_hash = 'another'");
  assert.equal(await front.refused("signature.showCard", { bookingId }), "INTERNAL_ERROR");
});

test("the ID number and the card are nowhere in the database as plain text, and the audit log says who read the card", async () => {
  const { server, db, reserve, arriving, desk, cardFor, sign, run, front, frontId } = await openForSigning();
  const { bookingId } = await reserve();
  const form = arriving(bookingId);
  await desk.do("signature.askToSign", cardFor(form));
  run("frontOffice.checkIn", { ...form, signature: { signatureId: await sign() } });
  await front.do("signature.showCard", { bookingId });
  const onDisk = ["hotel.db", "hotel.db-wal"].map((file) => fs.readFileSync(path.join(server.dataDir, file), "latin1")).join();
  assert.ok(onDisk.includes(GUEST.name));
  for (const text of ['"idLastFour"', "Pay all charges"]) assert.ok(!onDisk.includes(text), text);
  assert.ok(!new RegExp(`(?<![\\d.])${ID_CARD.number}(?!\\d)`).test(onDisk));
  const who = (command: string) => db.prepare("SELECT person_id, device_id IS NOT NULL FROM audit_log WHERE command = ? ORDER BY n DESC").raw().get(command);
  assert.deepEqual(who("signature.showCard"), [frontId, 0]);
  assert.deepEqual(who("signature.submitSignature"), [null, 1], "a tablet is no person");
});

test("a tablet that lost the network goes on from its last message", async () => {
  const { reserve, arriving, desk, deskId, tablet, cardFor } = await openForSigning();
  const first = await tablet.listen(undefined, "live/tablet");
  const { id } = (await first.next())!;
  first.cut();
  await desk.do("signature.askToSign", cardFor(arriving((await reserve()).bookingId)));
  const { nextOfAny } = await tablet.listen(id, "live/tablet");
  const message = (await nextOfAny())!;
  assert.deepEqual([message.event, message.data.id], ["change", deskId]);
});
