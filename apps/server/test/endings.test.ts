import assert from "node:assert/strict";
import { endQuote as endQuoteRead } from "@hms/contract/reservations/reads";
import { afterEach, test, vi } from "vitest";
import { timeOn } from "../src/kernel/businessDate.ts";
import { endingFee } from "../src/modules/reservations/endings.ts";
import { findBooking } from "../src/modules/reservations/bookings.ts";
import { openForGuests } from "./propertyHotel.ts";
import { countRows } from "./testServer.ts";

afterEach(() => { vi.useRealTimers(); });

const entries = (db: any) => db.prepare("SELECT kind, amount_kobo FROM folio_entries ORDER BY of_entry_id IS NOT NULL").raw().all();

test("cancelling in time is free, and the whole deposit is owed back", async () => {
  const { server, desk, night, reserve, show, freeOf, standard } = await openForGuests();
  const { bookingId } = await reserve({ arrival: night(10), nights: 2, deposit: { amountKobo: 3_000_000, method: "cash" } });
  const { quote } = endQuoteRead.result.parse((await desk.read(`reservations/endQuote?bookingId=${bookingId}&kind=cancelled`)).body);
  assert.deepEqual([quote!.feeKobo, quote!.keptKobo, quote!.owedBackKobo], [0, 0, 3_000_000]);
  assert.deepEqual(await desk.do("reservations.cancelBooking", { bookingId, reason: "Flight cancelled", keptKobo: 0 }), { keptKobo: 0, billedKobo: 0, owedBackKobo: 3_000_000 });
  const { status, ending, totalKobo, paidKobo, nightList } = await show(bookingId);
  assert.deepEqual([status, ending.reason, ending.owedBackKobo, totalKobo, paidKobo, nightList], ["cancelled", "Flight cancelled", 3_000_000, 0, 3_000_000, []]);
  assert.deepEqual((await freeOf(standard, 12)).slice(9), [2, 2, 2]);
  assert.deepEqual(entries(server.db), []);
  assert.equal(await desk.refused("reservations.cancelBooking", { bookingId, reason: "Again", keptKobo: 0 }), "NOT_OPEN");
  assert.equal((await desk.read(`reservations/endQuote?bookingId=${bookingId}&kind=cancelled`)).body.quote, null);
});

test("the fee is a share of one night, starts exactly at the free hours, and is never above what was paid", async () => {
  const { server, night, reserve } = await openForGuests();
  const { db } = server;
  const { bookingId } = await reserve({ arrival: night(10), nights: 3, deposit: { amountKobo: 1_000_000, method: "cash" } });
  const booking = findBooking(db, bookingId)!;
  const checkIn = timeOn(night(10), "14:00");
  const hour = 60 * 60_000;
  const fee = (kind: "cancelled" | "no show", hoursBefore: number) => {
    const { hoursAhead, feeKobo, keptKobo, owedBackKobo } = endingFee(db, booking, kind, checkIn - hoursBefore * hour);
    return [hoursAhead, feeKobo, keptKobo, owedBackKobo];
  };
  assert.deepEqual(fee("cancelled", 48), [48, 0, 0, 1_000_000]);
  assert.deepEqual(fee("cancelled", 47.99), [47, 1_750_000, 1_000_000, 0], "half of ₦35,000, but only ₦10,000 was paid");
  assert.deepEqual(fee("no show", -9), [-9, 3_500_000, 1_000_000, 0]);
});

test("a late booking that moves away still owes the cancellation fee, on the higher of the two rates", async () => {
  const { owner, desk, night, reserve, form, plan, standard } = await openForGuests();
  await owner.do("property.setNightPrices", { ratePlanId: plan, squares: [{ roomTypeId: standard, night: night(100) }], priceKobo: 1_000_000 });
  await owner.do("property.setNightPrices", { ratePlanId: plan, squares: [{ roomTypeId: standard, night: night(200) }], priceKobo: 6_000_000 });
  const deposit = { amountKobo: 3_762_500, method: "cash" };
  const { bookingId } = await reserve({ deposit });
  const quote = async (id = bookingId) => (await desk.read(`reservations/endQuote?bookingId=${id}&kind=cancelled`)).body.quote;
  let version = 1;
  const move = async (to: number, id = bookingId, seen = version) => desk.do("reservations.changeDates", {
    bookingId: id, version: seen, arrival: night(to), nights: 1, ratePlanId: plan, totalKobo: (await form({ arrival: night(to) })).totalKobo,
  });
  assert.equal((await quote()).feeKobo, 1_750_000);
  ({ version } = await move(100));
  assert.equal((await quote()).feeKobo, 1_750_000, "not free, and not on the cheap night");
  ({ version } = await move(200));
  assert.equal((await quote()).feeKobo, 3_000_000, "the new night costs more");
  ({ version } = await move(100));
  assert.deepEqual(await desk.do("reservations.cancelBooking", { bookingId, reason: "Changed plans", keptKobo: 1_750_000 }), { keptKobo: 1_750_000, billedKobo: 0, owedBackKobo: 2_012_500 });

  const early = await reserve({ arrival: night(50), deposit });
  await move(60, early.bookingId, 1);
  assert.equal((await quote(early.bookingId)).feeKobo, 0, "one that moved in its free time has the new deadline");
  await move(0, early.bookingId, 2);
  assert.equal((await quote(early.bookingId)).feeKobo, 1_750_000);
});

test("a late cancellation keeps the fee as a fee and its VAT", async () => {
  const { server, desk, reserve, show, today, roomIds } = await openForGuests();
  const { bookingId } = await reserve({ rooms: [{ roomId: roomIds["101"], from: today }], deposit: { amountKobo: 2_000_000, method: "cash" } });
  assert.equal(await desk.refused("reservations.cancelBooking", { bookingId, reason: "Changed plans", keptKobo: 0 }), "FEE_CHANGED");
  assert.equal(countRows(server.db, "booking_endings"), 0);
  assert.deepEqual(await desk.do("reservations.cancelBooking", { bookingId, reason: "Changed plans", keptKobo: 1_750_000 }), { keptKobo: 1_750_000, billedKobo: 0, owedBackKobo: 250_000 });
  const vat = Math.round(1_750_000 * 7.5 / 107.5);
  assert.deepEqual(entries(server.db), [["cancellation fee", 1_750_000 - vat], ["vat", vat]]);
  assert.equal((await show(bookingId)).totalKobo, 1_750_000);
  await reserve({ rooms: [{ roomId: roomIds["101"], from: today }] });
});

test("a no-show only from the day the guest was due, and with its own fee", async () => {
  const { server, desk, night, reserve, show } = await openForGuests();
  const later = await reserve({ arrival: night(1) });
  assert.equal(await desk.refused("reservations.markNoShow", { bookingId: later.bookingId, reason: "Did not come", keptKobo: 0 }), "NOT_DUE");
  const { bookingId } = await reserve({ deposit: { amountKobo: 3_762_500, method: "cash" } });
  assert.deepEqual(await desk.do("reservations.markNoShow", { bookingId, reason: "Did not come", keptKobo: 3_500_000 }), { keptKobo: 3_500_000, billedKobo: 0, owedBackKobo: 262_500 });
  assert.equal((await show(bookingId)).status, "no show");
  assert.equal(entries(server.db)[0][0], "no-show fee");
});

test("pressing cancel twice keeps one fee, also from two desks", async () => {
  const { server, desk, owner, reserve } = await openForGuests();
  const { bookingId } = await reserve({ deposit: { amountKobo: 2_000_000, method: "cash" } });
  const input = { bookingId, reason: "Changed plans", keptKobo: 1_750_000 };
  const answers = await Promise.all([desk, owner, desk, owner].map((each) => each.send("reservations.cancelBooking", input)));
  assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 409, 409, 409]);
  assert.equal(countRows(server.db, "folio_entries"), 2);
});
