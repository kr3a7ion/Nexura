// The registration card that a guest signs: this stay, in the words the guest reads.
import type { Kobo } from "@hms/contract/money";
import type { GuestContact, IdCard } from "@hms/contract/guests/guests";
import type { Db } from "../../kernel/db.ts";
import { sayNight } from "../../kernel/nights.ts";
import { lastFourOf } from "../guests/public.ts";
import { readHotel } from "../settings/public.ts";
import type { CardDetails } from "../signature/public.ts";
import { timeToLeave } from "./stays.ts";

interface Stay {
  guest: GuestContact;
  idCard: IdCard;
  adults: number;
  children: number;
  roomId: string;
  arrival: string;
  departure: string;
  /** Null: the hotel's own time. */
  leavesBy: string | null;
  nights: readonly { rateKobo: Kobo }[];
  /** The whole stay, with tax. */
  totalKobo: Kobo;
}

export function cardOf(db: Db, { guest, idCard, adults, children, roomId, arrival, departure, leavesBy, nights, totalKobo }: Stay): CardDetails {
  const time = timeToLeave(db, { leavesBy });
  const { name: hotel, details } = readHotel(db);
  const room = db.prepare("SELECT r.number AS room, t.name AS type, r.floor FROM rooms r JOIN room_types t ON t.id = r.room_type_id WHERE r.id = ?")
    .get(roomId) as Pick<CardDetails, "room" | "type" | "floor">;
  const [first] = nights;
  return {
    hotel, guest: guest.name, phone: guest.phone, adults, children,
    // Enough to know the ID by. The whole number stays in the guest's record. This is the only place that decides it.
    idType: idCard.type, idLastFour: lastFourOf(idCard.number),
    ...room, from: arrival, to: departure, nights: nights.length,
    nightlyKobo: nights.every(({ rateKobo }) => rateKobo === first!.rateKobo) ? first!.rateKobo : null,
    totalKobo,
    leavesBy: time,
    terms: [
      "Pay all charges for this stay.",
      `Leave by ${time} on ${sayNight(departure)}.`,
      ...(details.quietHours ? [`Keep quiet hours, ${details.quietHours}.`] : []),
      "Pay for any damage I cause to hotel property.",
    ],
  };
}
