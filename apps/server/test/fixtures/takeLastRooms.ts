// Takes a room for each night it is told, and says how that went. A test runs two at once.
import readline from "node:readline";
import { contextOf, hold, openQuickly, Refused } from "../smallHotel.ts";

const [, , file, desk] = process.argv;
const context = contextOf(openQuickly(file!));
console.log("ready");
readline.createInterface({ input: process.stdin }).on("line", (night) => {
  try {
    hold(context, { bookingId: `${desk}-${night}`, roomTypeId: "Suite", nights: [{ night, rateKobo: 1, roomId: null }] });
    console.log("won");
  } catch (err) {
    console.log(err instanceof Refused ? err.code : String(err));
  }
});
