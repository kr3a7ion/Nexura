import * as contract from "@hms/contract/frontOffice/stays";
import { workingDay } from "../../../kernel/businessDate.ts";
import { giveRoom, holdNights } from "../../../kernel/roomNights.ts";
import { handle } from "../../../runner/handler.ts";
import { billMoney, groupFolioOf } from "../../finance/public.ts";
import { reportMove } from "../../guestRequests/public.ts";
import { guestMoved } from "../../housekeeping/public.ts";
import { addBookingNote, changeBooking, mustCost, mustFitIn, paidByGroup } from "../../reservations/public.ts";
import { endKeys, issueKeys, keepKeysUntil } from "../../security/public.ts";
import { readHotel } from "../../settings/public.ts";
import { longerStay, nightsAfterMove, saveRates } from "../prices.ts";
import { getBooking, getCurrentStay, keysEnd, mustBeReady } from "../stays.ts";

const extendStay = handle(contract.extendStay, (input, context) => {
  const { db, now, refuse } = context;
  const booking = getCurrentStay(context, input);
  const { id, groupId, departure: until } = booking;
  const last = booking.nights.at(-1)!;
  const { added, departure, totalKobo } = longerStay(db, booking, input.nights, input.roomId);
  const paidNights = groupId === null ? [] : paidByGroup(db, groupId, last.roomTypeId, added.map(({ night }) => night));
  const groupFolioId = groupId === null ? null : groupFolioOf(db, groupId).id;
  const after = changeBooking(context, booking, () => {
    // Someone who stayed on without saying so may still pay for the night that has passed.
    const today = [workingDay(db, now), until].sort()[0]!;
    holdNights({ db, today, refuse }, {
      bookingId: id, roomTypeId: last.roomTypeId,
      nights: added.map((each) => ({ ...each, roomId: input.roomId ?? last.roomId, billFolioId: paidNights.includes(each.night) ? groupFolioId : null })),
    });
    db.prepare("UPDATE bookings SET departure = ? WHERE id = ?").run(departure, id);
  });
  mustCost(context, totalKobo, input.totalKobo);
  keepKeysUntil(context, id, keysEnd(db, after));
  return { version: after.version };
});

const moveRoom = handle(contract.moveRoom, (input, context) => {
  const { db, now, refuse } = context;
  const { roomId, reason } = input;
  const booking = getCurrentStay(context, input);
  const { id, roomId: oldRoomId } = booking;
  if (roomId === oldRoomId) throw refuse("SAME_ROOM", "The guest is in that room already.", { field: "roomId" });
  mustBeReady(context, roomId);
  const today = workingDay(db, now);
  const left = nightsAfterMove(db, booking, roomId, today);
  const after = changeBooking(context, booking, () => {
    giveRoom({ db, today, refuse }, id, (night) => left.find((each) => each.night === night)!.roomId!);
    saveRates(context, booking, left);
    db.prepare("UPDATE bookings SET room_id = ? WHERE id = ?").run(roomId, id);
  });
  mustFitIn(context, left[0]!.roomTypeId, booking);
  mustCost(context, billMoney(db, { bookingId: id }).totalKobo, input.totalKobo);
  addBookingNote(context, id, `Moved to another room. ${reason}`);
  guestMoved(context, id, oldRoomId!);
  reportMove(context, id);
  issueKeys(context, id, roomId, keysEnd(db, after), endKeys(context, id));
  return { version: after.version };
});

const setLateCheckout = handle(contract.setLateCheckout, (input, context) => {
  const { db, refuse } = context;
  const { leavesBy } = input;
  const booking = getCurrentStay(context, input);
  const { checkOutTime } = readHotel(db).details;
  if (leavesBy < checkOutTime) throw refuse("TOO_SOON", `Every guest may stay until ${checkOutTime}.`, { field: "leavesBy" });
  const after = changeBooking(context, booking, () => db.prepare("UPDATE bookings SET leaves_by = ? WHERE id = ?").run(leavesBy, booking.id));
  keepKeysUntil(context, booking.id, keysEnd(db, after));
  return { version: after.version };
});

const addStayNote = handle(contract.addStayNote, ({ bookingId, text }, context) => {
  getBooking(context, bookingId);
  addBookingNote(context, bookingId, text);
  return {};
});

export const stayingHandlers = [extendStay, moveRoom, setLateCheckout, addStayNote];
