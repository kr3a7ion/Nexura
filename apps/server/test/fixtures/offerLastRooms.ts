// Offers a room for each night it is told, to the one guest who waits for that night at this desk. A test runs two at once.
import readline from "node:readline";
import { openDatabase } from "../../src/kernel/db.ts";
import { immediateTransaction } from "../../src/kernel/tx.ts";
import { makeOffer, readEntries, roomsToOffer } from "../../src/modules/reservations/waitlist.ts";
import { TODAY } from "../smallHotel.ts";

const [, , file, desk] = process.argv;
const db = openDatabase(file!);
console.log("ready");
readline.createInterface({ input: process.stdin }).on("line", (night) => {
  try {
    const isOffered = immediateTransaction(db, () => {
      const entry = readEntries(db).find(({ id }) => id === `${desk}-${night}`)!;
      // As if the other guest were not on the list, so that only the room itself can stop the second offer.
      const room = roomsToOffer(db, TODAY, [entry]).get(entry.id);
      if (room) makeOffer({ db, now: 1, today: TODAY, changed: () => {} }, entry, room, 2);
      return room !== undefined;
    });
    console.log(isOffered ? "won" : "NO_ROOM_LEFT");
  } catch (err) {
    console.log(String(err));
  }
});
