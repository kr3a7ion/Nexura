import { addKobo } from "@hms/contract/money";
import * as contract from "@hms/contract/reservations/reads";
import { workingDay } from "../../kernel/businessDate.ts";
import { freeRooms, shareRooms } from "../../kernel/freeRooms.ts";
import { addNights } from "../../kernel/nights.ts";
import { vatOn } from "../../kernel/tax.ts";
import { answer } from "../../runner/reader.ts";
import { folioOf, paymentsOf } from "../finance/public.ts";
import { nameKey, phonePart } from "../guests/public.ts";
import { readHotel } from "../settings/public.ts";
import { extrasOf, findBooking, summaryOf } from "./bookings.ts";
import { endingFee } from "./endings.ts";

const bookings = answer(contract.bookings, ({ from, nights, status, limit, after }, { db }) => {
  const rows = db.prepare(`
    SELECT id, arrival || '|' || id AS mark FROM bookings
    WHERE arrival < @until AND departure >= @from AND (@status IS NULL OR status = @status) AND arrival || '|' || id > @after
    ORDER BY arrival, id LIMIT @limit`)
    .all({ from, until: addNights(from, nights), status: status ?? null, after, limit: limit + 1 }) as { id: string; mark: string }[];
  const page = rows.slice(0, limit);
  return {
    items: page.map(({ id }) => summaryOf(db, findBooking(db, id)!)),
    next: rows.length > limit ? page.at(-1)!.mark : null,
  };
});

const search = answer(contract.search, ({ text }, { db }) => {
  const ids = db.prepare(`
    SELECT b.id FROM bookings b JOIN guests g ON g.id = b.guest_id
    WHERE instr(lower(b.number), @text) OR instr(g.name_key, @text) OR instr(lower(g.email), @text) OR (@digits <> '' AND instr(g.phone_key, @digits))
    ORDER BY b.arrival DESC, b.id DESC LIMIT 50`)
    .pluck().all({ text: nameKey(text), digits: phonePart(text) }) as string[];
  return { items: ids.map((id) => summaryOf(db, findBooking(db, id)!)) };
});

const booking = answer(contract.booking, ({ bookingId }, { db }) => {
  const found = findBooking(db, bookingId);
  if (!found) return { booking: null };
  const summary = summaryOf(db, found);
  const nightList = found.nights.map(({ night, roomId, rateKobo, charge }) => ({ night, roomId, rateKobo, vatKobo: vatOn(db, rateKobo, night), charge }));
  const { depositNights } = readHotel(db).bookingPolicy;
  const deposit = addKobo(...nightList.slice(0, depositNights).flatMap(({ rateKobo, vatKobo }) => [rateKobo, vatKobo]));
  const ending = db.prepare(`
    SELECT e.reason, e.fee_kobo AS feeKobo, e.kept_kobo AS keptKobo, s.name AS "by", e.ended_at AS at
    FROM booking_endings e JOIN staff s ON s.id = e.ended_by WHERE e.booking_id = ?`).get(bookingId) as
    { reason: string; feeKobo: number; keptKobo: number; by: string; at: number } | undefined;
  return {
    booking: {
      ...summary,
      ratePlanId: found.ratePlanId,
      nightList,
      extras: extrasOf(db, found),
      folioNumber: folioOf(db, bookingId).number,
      payments: paymentsOf(db, bookingId),
      depositDueKobo: Math.max(0, deposit - summary.paidKobo),
      ending: ending ? { ...ending, owedBackKobo: summary.paidKobo - ending.keptKobo } : null,
    },
  };
});

const toAssign = answer(contract.toAssign, ({ from, nights }, { db, now }) => {
  const today = workingDay(db, now);
  const ids = db.prepare(`
    SELECT id FROM bookings b WHERE status = 'confirmed' AND arrival >= ? AND arrival < ?
      AND EXISTS (SELECT 1 FROM room_nights WHERE booking_id = b.id AND occupies = 1 AND room_id IS NULL AND night >= ?)
    ORDER BY arrival, id`).pluck().all(from, addNights(from, nights), today) as string[];
  return {
    items: ids.map((id) => {
      const found = findBooking(db, id)!;
      const left = found.nights.map(({ night }) => night).filter((night) => night >= today);
      const free = freeRooms(db, found.roomTypeId, left);
      return { booking: summaryOf(db, found), freeRooms: free, split: free.length > 0 ? null : shareRooms(db, found.roomTypeId, left) };
    }),
  };
});

const endQuote = answer(contract.endQuote, ({ bookingId, kind }, { db, now }) => {
  const found = findBooking(db, bookingId);
  return { quote: found?.status === "confirmed" ? endingFee(db, found, kind, now) : null };
});

export const reservationReaders = [bookings, search, booking, toAssign, endQuote];
