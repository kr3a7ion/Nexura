import * as contract from "@hms/contract/guests/guests";
import { handle } from "../../../runner/handler.ts";
import { addNote, changeGuest, findGuest, findSamePerson, getGuest, makeGuest } from "../guests.ts";
import { idNumberOf } from "../idCards.ts";

const addGuest = handle(contract.addGuest, ({ contact, care }, context) => {
  const twin = findSamePerson(context.db, contact);
  if (twin) {
    const { name, number } = findGuest(context.db, twin)!;
    throw context.refuse("ALREADY_THERE", `${name} already has a profile, ${number}.`, { details: { guestId: twin } });
  }
  return makeGuest(context, { ...contact, ...care });
});

const updateGuest = handle(contract.updateGuest, ({ guestId, version, contact, care }, context) => {
  const current = getGuest(context, guestId);
  if (current.version !== version) throw context.refuse("CHANGED", "Someone else changed this profile.", { details: { current } });
  return { version: changeGuest(context, guestId, { ...contact, ...care }) };
});

const addGuestNote = handle(contract.addGuestNote, ({ guestId, text }, context) => {
  getGuest(context, guestId);
  addNote(context, guestId, text);
  return {};
});

const showIdNumber = handle(contract.showIdNumber, ({ guestId }, context) => {
  const { db, changed, refuse } = context;
  const { version } = getGuest(context, guestId);
  const number = idNumberOf(db, guestId);
  if (!number) throw refuse("NO_ID", "This guest has not shown an ID yet.");
  changed({ topic: "guests", record: "guest", id: guestId, version, before: null, after: { hasSeen: "ID number" } });
  return { number };
});

export const guestHandlers = [addGuest, updateGuest, addGuestNote, showIdNumber];
