import * as contract from "@hms/contract/guests/guests";
import { handle } from "../../../runner/handler.ts";
import { addNote, changeGuest, findGuest, findSamePerson, getGuest, makeGuest } from "../guests.ts";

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

export const guestHandlers = [addGuest, updateGuest, addGuestNote];
