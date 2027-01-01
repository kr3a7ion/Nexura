import assert from "node:assert/strict";
import { test } from "vitest";
import { checkOutDay, workingDay } from "../src/kernel/businessDate.ts";
import { sayNights } from "../src/kernel/nights.ts";
import { newDatabase } from "./newDatabase.ts";
import { tempDir } from "./tempDir.ts";

test("the working day starts at 6 in Lagos, and a closed day is never worked again", () => {
  const db = newDatabase(tempDir());
  // Lagos is an hour ahead of UTC.
  const days = (time: string) => [workingDay(db, Date.parse(time)), checkOutDay(db, Date.parse(time))];
  assert.deepEqual(days("2026-06-24T22:59Z"), ["2026-06-24", "2026-06-24"]);
  assert.deepEqual(days("2026-06-24T23:00Z"), ["2026-06-24", "2026-06-25"], "past midnight, last night is still being sold");
  assert.deepEqual(days("2026-06-25T04:59Z"), ["2026-06-24", "2026-06-25"]);
  assert.deepEqual(days("2026-06-25T05:00Z"), ["2026-06-25", "2026-06-25"]);
  assert.deepEqual(days("2027-01-01T04:00Z"), ["2026-12-31", "2027-01-01"]);

  const setBooks = db.prepare("UPDATE hotel SET business_date = ?");
  setBooks.run("2026-06-25");
  assert.equal(days("2026-06-25T01:00Z")[0], "2026-06-25", "Finance closed the 24th early");
  setBooks.run("2026-06-20");
  assert.equal(days("2026-06-25T05:00Z")[0], "2026-06-25", "Finance is behind, and the hotel is not");
  db.close();
});

test("nights in a sentence", () => {
  assert.equal(sayNights(["2026-06-24", "2026-07-01"]), "24 June, 1 July");
  assert.equal(sayNights(["2026-06-24", "2026-06-25", "2026-06-26", "2026-06-27"]), "24 June, 25 June, 26 June and 1 more");
});
