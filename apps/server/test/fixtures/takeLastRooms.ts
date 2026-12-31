// Takes a room for each night it is told, and says how that went. A test runs two at once.
import readline from "node:readline";
import { openDatabase } from "../../src/kernel/db.ts";
import { holdNights } from "../../src/kernel/roomNights.ts";
import { contextOf, Refused } from "../smallHotel.ts";

const [, , file, desk] = process.argv;
const context = contextOf(openDatabase(file!));
console.log("ready");
readline.createInterface({ input: process.stdin }).on("line", (night) => {
  try {
    holdNights(context, { bookingId: `${desk}-${night}`, roomTypeId: "Suite", nights: [{ night, rateKobo: 1, roomId: null }] });
    console.log("won");
  } catch (err) {
    console.log(err instanceof Refused ? err.code : String(err));
  }
});
