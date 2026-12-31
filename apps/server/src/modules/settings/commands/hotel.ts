import * as contract from "@hms/contract/settings/hotel";
import { handle } from "../../../runner/handler.ts";
import { changeHotel, mustBeCurrent, saveSetting } from "../public.ts";

const setHotelDetails = handle(contract.setHotelDetails, ({ version, details }, context) => {
  const { db, person, refuse } = context;
  if (person.role !== "MGT") throw refuse("NOT_YOURS", "Only a hotel manager changes these settings.");
  mustBeCurrent(context, version);
  return changeHotel(context, () => saveSetting(db, "details", details));
});

const setBookingPolicy = handle(contract.setBookingPolicy, ({ version, policy }, context) => {
  const { db, person, refuse } = context;
  if (person.role !== "MGT") throw refuse("NOT_YOURS", "Only a hotel manager changes the hotel's terms.");
  mustBeCurrent(context, version);
  return changeHotel(context, () => saveSetting(db, "bookingPolicy", policy));
});

const setExtras = handle(contract.setExtras, ({ version, extras }, context) => {
  const { db, person, refuse } = context;
  if (person.role !== "MGT") throw refuse("NOT_YOURS", "Only a hotel manager changes what the hotel sells.");
  mustBeCurrent(context, version);
  const names = extras.map(({ name }) => name.toLowerCase());
  const twice = names.findIndex((name, i) => names.indexOf(name) !== i);
  if (twice >= 0) throw refuse("LISTED_TWICE", `${extras[twice]!.name} is listed twice.`);
  return changeHotel(context, () => {
    db.prepare("DELETE FROM extras").run();
    const add = db.prepare("INSERT INTO extras (name, price_kobo, per) VALUES (@name, @priceKobo, @per)");
    for (const extra of extras) add.run(extra);
  });
});

export const hotelHandlers = [setHotelDetails, setBookingPolicy, setExtras];
