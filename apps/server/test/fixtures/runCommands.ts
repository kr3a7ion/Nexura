// Carries out each command it is told, and says how that went. A test runs two at once.
import readline from "node:readline";
import { openDatabase } from "../../src/kernel/db.ts";
import { atDesk } from "../desk.ts";
import { Refused } from "../smallHotel.ts";

const { run } = atDesk(openDatabase(process.argv[2]!), "test");
console.log("ready");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { name, input } = JSON.parse(line);
  try {
    console.log(JSON.stringify(run(name, input)));
  } catch (err) {
    console.log(JSON.stringify({ refused: err instanceof Refused ? err.code : String(err) }));
  }
});
