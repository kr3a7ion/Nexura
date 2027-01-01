import * as contract from "@hms/contract/settings/hotel";
import type { AppError } from "../../../kernel/appError.ts";
import { handle } from "../../../runner/handler.ts";
import { changeHotel, mustBeCurrent, saveSetting } from "../public.ts";

/** Case does not matter. */
function mustDiffer(names: readonly string[], refuse: (code: "LISTED_TWICE", message: string) => AppError): void {
  const plain = names.map((name) => name.toLowerCase());
  const twice = plain.findIndex((name, i) => plain.indexOf(name) !== i);
  if (twice >= 0) throw refuse("LISTED_TWICE", `${names[twice]} is listed twice.`);
}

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
  mustDiffer(extras.map(({ name }) => name), refuse);
  return changeHotel(context, () => {
    db.prepare("DELETE FROM extras").run();
    const add = db.prepare("INSERT INTO extras (name, price_kobo, per) VALUES (@name, @priceKobo, @per)");
    for (const extra of extras) add.run(extra);
  });
});

const setLaundryPrices = handle(contract.setLaundryPrices, ({ version, laundry }, context) => {
  const { db, person, refuse } = context;
  if (person.role !== "MGT") throw refuse("NOT_YOURS", "Only a hotel manager changes prices.");
  mustBeCurrent(context, version);
  mustDiffer(laundry.prices.map(({ item }) => item), refuse);
  return changeHotel(context, () => saveSetting(db, "laundry", laundry));
});

export const hotelHandlers = [setHotelDetails, setBookingPolicy, setExtras, setLaundryPrices];
