import type { GuestContact } from "@hms/contract/guests/guests";
import type { Context } from "../../runner/handler.ts";
import { addNote, changeGuest, findSamePerson, getGuest, makeGuest, nameKey, phoneKey, removeGuest, type Details, type Guest } from "./guests.ts";

export { lastFourOf, recordIdCard } from "./idCards.ts";
export { nameKey, phonePart } from "./guests.ts";

/** Everything a person wrote down, without what was left empty. */
const given = <T extends object>(details: T): Partial<T> =>
  Object.fromEntries(Object.entries(details).filter(([, value]) => value !== "" && value !== false)) as Partial<T>;

/** The details of a second profile that the one we keep has otherwise, for a note. */
function otherDetails(keep: Guest, drop: Guest): string {
  const labels = {
    phone: "phone", email: "email", nationality: "nationality", address: "address", company: "company",
    companyAddress: "company address", companyTin: "company tax number", tier: "tier",
  } as const;
  const isSame = (field: keyof typeof labels) => {
    const key = field === "phone" ? phoneKey : nameKey;
    return key(keep[field]) === key(drop[field]);
  };
  return (Object.keys(labels) as (keyof typeof labels)[])
    .filter((field) => keep[field] !== "" && drop[field] !== "" && !isSame(field))
    .map((field) => `${labels[field]} ${drop[field]}`).join(", ");
}

/** Both, because one that is lost can harm the guest. */
const bothAllergies = (one: string, other: string) =>
  (nameKey(one) === nameKey(other) ? one : [one, other].filter((allergy) => allergy !== "").join("; "));

/**
 * Puts a booking's guest on their profile, and makes one if they are new. What they gave now replaces older
 * details. What was left empty changes nothing.
 */
export function recordGuest(context: Context<{ NO_SUCH_GUEST: 404; OTHER_NAME: 409 }>, guestId: string | null, contact: GuestContact, isVip: boolean): string {
  if (guestId !== null) {
    const { name } = getGuest(context, guestId);
    if (nameKey(name) !== nameKey(contact.name)) {
      throw context.refuse("OTHER_NAME", `This is ${name}'s profile. Change the name there, or book a new guest.`, { field: "guest.name" });
    }
  }
  const id = guestId ?? findSamePerson(context.db, contact);
  if (id === undefined) return makeGuest(context, { ...contact, isVip, tier: "", allergy: "" }).guestId;
  const { name: _, ...rest } = contact;
  changeGuest(context, id, given({ ...rest, isVip }));
  return id;
}

/** Joins one profile into another, and returns the version of the one that is kept. `moveBookings` gives it the bookings. */
export function joinGuests(context: Context<{ NO_SUCH_GUEST: 404 }>, keepId: string, dropId: string, reason: string, moveBookings: () => void): number {
  const details = ({ number: _, version: __, ...rest }: Guest): Details => rest;
  const keep = getGuest(context, keepId);
  const drop = getGuest(context, dropId);
  const version = changeGuest(context, keepId, {
    ...details(drop), ...given(details(keep)), allergy: bothAllergies(keep.allergy, drop.allergy),
  });
  moveBookings();
  context.db.prepare("UPDATE guest_notes SET guest_id = ? WHERE guest_id = ?").run(keepId, dropId);
  const others = otherDetails(keep, drop);
  addNote(context, keepId, `Joined with ${drop.name}, ${drop.number}. ${reason.replace(/\.$/, "")}.${others && ` Also had: ${others}.`}`);
  removeGuest(context, dropId);
  return version;
}
