import * as contract from "@hms/contract/guests/guests";
import type { BOOKING_STATUSES } from "@hms/contract/reservations/fields";
import { answer } from "../../runner/reader.ts";
import { idCardOf } from "./idCards.ts";
import { findGuest, nameKey, phonePart } from "./guests.ts";

const guests = answer(contract.guests, ({ text, limit, after }, { db }) => {
  const rows = db.prepare(`
    SELECT id, number, name, phone, email, tier, is_vip AS isVip, name_key || '|' || id AS mark,
           (SELECT count(*) FROM bookings WHERE guest_id = g.id) AS bookings
    FROM guests g
    WHERE name_key || '|' || id > @after
      AND (instr(name_key, @name) OR instr(lower(email), @name) OR lower(number) = @name OR (@digits <> '' AND instr(phone_key, @digits)))
    ORDER BY mark LIMIT @limit`)
    .all({ after, name: nameKey(text), digits: phonePart(text), limit: limit + 1 }) as
    { id: string; number: string; name: string; phone: string; email: string; tier: (typeof contract.TIERS)[number]; isVip: 0 | 1; mark: string; bookings: number }[];
  const page = rows.slice(0, limit);
  return {
    items: page.map(({ mark: _, isVip, ...row }) => ({ ...row, isVip: isVip === 1 })),
    next: rows.length > limit ? page.at(-1)!.mark : null,
  };
});

const guest = answer(contract.guest, ({ guestId }, { db }) => {
  const found = findGuest(db, guestId);
  if (!found) return { guest: null };
  return {
    guest: {
      id: guestId,
      ...found,
      idCard: idCardOf(db, guestId),
      notes: db.prepare(`
        SELECT n.text, s.name AS "by", n.created_at AS at FROM guest_notes n JOIN staff s ON s.id = n.created_by
        WHERE n.guest_id = ? ORDER BY n.id DESC`).all(guestId) as { text: string; by: string; at: number }[],
      bookings: db.prepare("SELECT id, number, status, arrival, departure FROM bookings WHERE guest_id = ? ORDER BY arrival DESC, id DESC")
        .all(guestId) as { id: string; number: string; status: (typeof BOOKING_STATUSES)[number]; arrival: string; departure: string }[],
    },
  };
});

export const guestReaders = [guests, guest];
