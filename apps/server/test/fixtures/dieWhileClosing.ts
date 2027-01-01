// Closes the day, and is killed after so many changes to the database. With 0 it lives, and says how many there were.
import { openDatabase } from "../../src/kernel/db.ts";
import { atDesk } from "../desk.ts";

const [file, personId, day, dieAfter] = process.argv.slice(2) as [string, string, string, string];
const db = openDatabase(file);
const { prepare } = db;
let writes = 0;
db.prepare = ((sql: string) => {
  const statement = prepare.call(db, sql);
  const run = statement.run.bind(statement) as (...values: unknown[]) => ReturnType<typeof statement.run>;
  statement.run = (...values: unknown[]) => {
    const done = run(...values);
    if (++writes === Number(dieAfter)) process.kill(process.pid, "SIGKILL");
    return done;
  };
  return statement;
}) as typeof db.prepare;
atDesk(db, personId).run("finance.closeDay", { day });
console.log(writes);
