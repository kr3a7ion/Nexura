import * as contract from "@hms/contract/settings/hotel";
import { answer } from "../../runner/reader.ts";
import { readHotel } from "./public.ts";

const hotel = answer(contract.hotel, (_query, { db }) => {
  const { name, version } = readHotel(db);
  return { name, version };
});

export const settingsReaders = [hotel];
