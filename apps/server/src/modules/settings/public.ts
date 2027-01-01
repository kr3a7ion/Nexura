import { BookingPolicy, HotelDetails, Laundry, type Extra as ExtraForSale } from "@hms/contract/settings/hotel";
import type { AppError, Extra } from "../../kernel/appError.ts";
import type { Db } from "../../kernel/db.ts";
import type { Context } from "../../runner/handler.ts";

export interface Hotel {
  id: string;
  name: string;
  version: number;
  setUpAt: number | null;
  businessDate: string | null;
  departmentsOn: string[];
  details: HotelDetails;
  bookingPolicy: BookingPolicy;
  extras: ExtraForSale[];
  laundry: Laundry;
}

const SETTINGS = { details: HotelDetails, bookingPolicy: BookingPolicy, laundry: Laundry };

/** What was never saved, or came with an update, has its starting value. */
function readSetting(db: Db, name: keyof typeof SETTINGS): object {
  const saved = db.prepare("SELECT value FROM settings WHERE name = ?").pluck().get(name) as string | undefined;
  return SETTINGS[name].parse(saved === undefined ? {} : JSON.parse(saved));
}

/** Use it inside changeHotel, which reports the change. */
export const saveSetting = (db: Db, name: keyof typeof SETTINGS, value: object) =>
  db.prepare("INSERT OR REPLACE INTO settings (name, value) VALUES (?, ?)").run(name, JSON.stringify(value));

export function readHotel(db: Db): Hotel {
  const row = db.prepare(`
    SELECT id, name, version, set_up_at AS setUpAt, business_date AS businessDate,
           (SELECT json_group_array(id ORDER BY id) FROM departments WHERE is_on = 1) AS departmentsOn
    FROM hotel`).get() as Pick<Hotel, "id" | "name" | "version" | "setUpAt" | "businessDate"> & { departmentsOn: string };
  return {
    ...row,
    departmentsOn: JSON.parse(row.departmentsOn),
    details: readSetting(db, "details") as HotelDetails,
    bookingPolicy: readSetting(db, "bookingPolicy") as BookingPolicy,
    extras: db.prepare("SELECT name, price_kobo AS priceKobo, per FROM extras ORDER BY position").all() as ExtraForSale[],
    laundry: readSetting(db, "laundry") as Laundry,
  };
}

/** Refuses a form that was opened before someone else's change. */
export function mustBeCurrent(
  { db, refuse }: { db: Db; refuse(code: "CHANGED", message: string, extra: Extra): AppError }, version: number,
): void {
  const current = readHotel(db);
  if (current.version === version) return;
  throw refuse("CHANGED", "Someone else changed the hotel's details.", {
    details: { current },
  });
}

/** Changes the hotel's own row, or what belongs to it. */
export function changeHotel({ db, now, changed }: Pick<Context, "db" | "now" | "changed">, write: () => void): { version: number } {
  const { id: _, version: __, ...before } = readHotel(db);
  write();
  db.prepare("UPDATE hotel SET version = version + 1, updated_at = ?").run(now);
  const { id, version, ...after } = readHotel(db);
  changed({ topic: "hotel", record: "hotel", id, version, before, after, central: after });
  return { version };
}
