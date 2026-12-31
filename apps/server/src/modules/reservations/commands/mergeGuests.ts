import { mergeGuests as command } from "@hms/contract/guests/guests";
import { handle } from "../../../runner/handler.ts";
import { joinGuests } from "../../guests/public.ts";
import { changeBooking, findBooking } from "../bookings.ts";

/** Here and not with the guests, because it moves bookings. */
export const mergeGuests = handle(command, ({ keepId, dropId, reason }, context) => {
  const { db } = context;
  const version = joinGuests(context, keepId, dropId, reason, () => {
    for (const id of db.prepare("SELECT id FROM bookings WHERE guest_id = ? ORDER BY id").pluck().all(dropId) as string[]) {
      changeBooking(context, findBooking(db, id)!, () => db.prepare("UPDATE bookings SET guest_id = ? WHERE id = ?").run(keepId, id));
    }
  });
  return { version };
});
