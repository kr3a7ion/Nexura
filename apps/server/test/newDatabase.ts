import { onTestFinished } from "vitest";
import { databaseIn } from "../src/kernel/dataFolder.ts";
import type { Db } from "../src/kernel/db.ts";
import { putReadyHotel } from "./readyHotel.ts";
import { openQuickly } from "./smallHotel.ts";

/** A new hotel without a server, closed when the test ends: Windows deletes no folder with an open file in it. */
export function newDatabase(dataDir: string): Db {
  putReadyHotel(dataDir);
  const db = openQuickly(databaseIn(dataDir));
  onTestFinished(() => { db.close(); });
  return db;
}
