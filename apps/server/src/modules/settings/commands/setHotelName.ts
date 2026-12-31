import { setHotelName as command } from "@hms/contract/settings/setHotelName";
import { handle } from "../../../runner/handler.ts";
import { changeHotel, mustBeCurrent } from "../public.ts";

export const setHotelName = handle(command, ({ version, name }, context) => {
  const { db, person, refuse } = context;
  if (person.role !== "MGT") throw refuse("NOT_YOURS", "Only a hotel manager changes these settings.");
  mustBeCurrent(context, version);
  return changeHotel(context, () => db.prepare("UPDATE hotel SET name = ?").run(name));
});
