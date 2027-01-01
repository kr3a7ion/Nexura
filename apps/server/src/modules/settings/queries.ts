import * as contract from "@hms/contract/settings/hotel";
import { workingDay } from "../../kernel/businessDate.ts";
import { answer } from "../../runner/reader.ts";
import { readHotel } from "./public.ts";

const hotel = answer(contract.hotel, (_query, { db, now }) => {
  const { name, version, details, bookingPolicy, extras, laundry, businessDate } = readHotel(db);
  return { name, version, details, bookingPolicy, extras, laundry, businessDate, workingDay: workingDay(db, now) };
});

export const settingsReaders = [hotel];
