import { setHotelName as command } from "@hms/contract/settings/setHotelName";
import { handle } from "../../../runner/handler.ts";

export const setHotelName = handle(command, ({ version, name }, { db, now, changed, refuse }) => {
  const hotel = db.prepare("SELECT id, name, version FROM hotel").get() as { id: string; name: string; version: number };
  if (hotel.version !== version) {
    throw refuse("CHANGED", "Someone else changed the hotel's name.", {
      details: { current: { name: hotel.name, version: hotel.version } },
    });
  }

  const next = version + 1;
  db.prepare("UPDATE hotel SET name = ?, version = ?, updated_at = ? WHERE id = ?").run(name, next, now, hotel.id);
  changed({
    topic: "hotel", record: "hotel", id: hotel.id, version: next,
    before: { name: hotel.name }, after: { name }, central: { name },
  });
  return { version: next };
});
