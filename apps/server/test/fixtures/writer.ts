// Writes pairs of rows without stopping until it is killed. It prints the number
// of each pair only after that pair has been saved.
import fs from "node:fs";
import { openDatabase } from "../../src/kernel/db.ts";
import { immediateTransaction } from "../../src/kernel/tx.ts";

const db = openDatabase(process.argv[2]!);
db.exec("CREATE TABLE IF NOT EXISTS entries (pair INTEGER, amount INTEGER, note TEXT)");
const insert = db.prepare("INSERT INTO entries VALUES (?, ?, ?)");
const note = "x".repeat(20_000);

let pair = db.prepare("SELECT coalesce(max(pair), 0) FROM entries").pluck().get() as number;
for (;;) {
  pair++;
  immediateTransaction(db, () => {
    insert.run(pair, 100, note);
    insert.run(pair, -100, note);
  });
  fs.writeSync(1, `${pair}\n`);
}
