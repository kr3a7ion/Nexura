// Carries out each command it is told, and says how that went. A test runs two at once.
import path from "node:path";
import readline from "node:readline";
import { openDatabase } from "../../src/kernel/db.ts";
import { openHotelKey } from "../../src/kernel/hotelKey.ts";
import { atDesk } from "../desk.ts";
import { Refused } from "../smallHotel.ts";

const file = process.argv[2]!;
const db = openDatabase(file);
openHotelKey(db, path.dirname(file));
const { run } = atDesk(db, "test");
console.log("ready");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { name, input } = JSON.parse(line);
  try {
    console.log(JSON.stringify(run(name, input)));
  } catch (err) {
    console.log(JSON.stringify({ refused: err instanceof Refused ? err.code : String(err) }));
  }
});
