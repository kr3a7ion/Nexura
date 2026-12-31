import assert from "node:assert/strict";
import type { BillLine } from "@hms/contract/finance/bills";
import { test } from "vitest";
import { addNights } from "../src/kernel/nights.ts";
import { openForBills } from "./billHotel.ts";
import { atDesk } from "./desk.ts";
import { VAT } from "./groupHotel.ts";
import { Refused } from "./smallHotel.ts";

const PRESSES = 120;
/** How often each button is pressed. */
const BUTTONS = { charge: 5, pay: 5, move: 8, company: 4, end: 1, post: 1, invoice: 1 };
type Button = keyof typeof BUTTONS;

/** Random numbers that are the same on every run, so a failure can be repeated. */
function seeded(seed: number) {
  let state = seed * 7919;
  const below = (n: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % n;
  };
  return { below, pick: <T>(items: readonly T[]) => items[below(items.length)]! };
}

const sum = (items: readonly number[]) => items.reduce((total, each) => total + each, 0);
const withVat = (lines: readonly BillLine[]) => sum(lines.map(({ amountKobo, vatKobo }) => amountKobo + vatKobo));

/**
 * Presses buttons at random, and keeps its own sums of what was told and handed over. After every press each bill must
 * be the sum of its lines and VAT, and all bills together must come to those sums, to the kobo.
 */
async function mix(seed: number): Promise<Set<string>> {
  const { below, pick } = seeded(seed);
  const { server, owner, ownerId, night, plan, standard, stay, holdGroup, pickUp, showGroup, accountId, openAccount, postStay } = await openForBills(8_000_000);
  const { db } = server;
  const { run, read } = atDesk(db, ownerId);
  await owner.do("property.setNightPrices", { ratePlanId: plan, squares: [0, 1, 2, 5, 6].map((n) => ({ roomTypeId: standard, night: night(n) })), priceKobo: 333_300 + 100 * seed });
  const accounts = [accountId, await openAccount({ name: "Aso Ltd", creditLimitKobo: 1_000_000 })];
  const { groupId } = await holdGroup({ rooms: [{ roomTypeId: standard, rooms: 4 }] });
  const groupBill = (await showGroup(groupId)).folioId;

  const billOf = (folioId: string) => read("finance.bill", { folioId }).bill as { number: string; lines: BillLine[] } & Record<string, any>;
  const show = (bookingId: string) => read("reservations.booking", { bookingId }).booking;
  const billsOf = (bookingId: string) => show(bookingId).bills.map(({ folioId }: { folioId: string }) => folioId) as string[];
  const allBills = () => db.prepare("SELECT id FROM folios ORDER BY rowid").pluck().all() as string[];

  const bookings: string[] = [];
  for (const n of [0, 0, 1, 1]) bookings.push((await stay({ arrival: night(n), nights: 2 })).bookingId);
  for (let n = 0; n < 4; n++) bookings.push((await pickUp(groupId, n)).bookingId);
  /** What each stay should cost, whoever pays, and the money handed over. */
  const costs = new Map(bookings.map((id) => [id, show(id).totalKobo as number]));
  let groupCosts = 0;
  let paid = 0;

  const press: Record<Button, () => void> = {
    charge() {
      const bookingId = pick(bookings);
      const isGroups = below(4) === 0;
      const unitKobo = 1 + below(99_999);
      const folioId = isGroups ? groupBill : pick(billsOf(bookingId).filter((id) => id !== groupBill));
      run("finance.postCharge", { folioId, category: "Bar", description: "Drinks", unitKobo, totalKobo: VAT(unitKobo) });
      if (isGroups) groupCosts += VAT(unitKobo);
      else costs.set(bookingId, costs.get(bookingId)! + VAT(unitKobo));
    },
    pay() {
      const folioId = pick(allBills());
      const payments = Array.from({ length: 1 + below(3) }, () => ({ amountKobo: 1 + below(400_000), method: "cash" }));
      run("finance.takePayment", { folioId, payments, dueKobo: billOf(folioId)["dueKobo"] });
      paid += sum(payments.map(({ amountKobo }) => amountKobo));
    },
    move() {
      const bookingId = pick(bookings);
      const folios = [...billsOf(bookingId), ...(bookings.indexOf(bookingId) > 3 ? [groupBill] : [])];
      const folioId = pick(folios);
      const toFolioId = pick(folios.filter((id) => id !== folioId));
      const lines = billOf(folioId).lines.filter((line) => line.counts && line.bookingId === bookingId && below(2) === 0);
      if (!toFolioId || lines.length === 0) return;
      run("finance.moveCharges", { folioId, toFolioId, lineIds: lines.map(({ id }) => id), totalKobo: withVat(lines) });
    },
    company() {
      const bookingId = pick(bookings);
      const lines = billOf(billsOf(bookingId)[0]!).lines.filter(({ counts }) => counts && below(3) > 0);
      if (lines.length === 0) return;
      run("finance.billCompany", { bookingId, accountId: pick(accounts), reference: `PO-${below(2)}`, lineIds: lines.map(({ id }) => id), totalKobo: withVat(lines) });
    },
    end() {
      const bookingId = pick(bookings);
      const kind = pick(["cancelled", "no show"]);
      const { quote } = read("reservations.endQuote", { bookingId, kind });
      const lines = [...new Set([...billsOf(bookingId), groupBill])].flatMap((id) => billOf(id).lines)
        .filter((line) => line.charge === "posted" && line.bookingId === bookingId);
      // Nobody cancels a stay that has begun.
      if (quote === null || lines.some(({ kind }) => kind === "room")) return;
      const { keptKobo, billedKobo } = quote;
      const { owedBackKobo } = run(kind === "cancelled" ? "reservations.cancelBooking" : "reservations.markNoShow", { bookingId, reason: "Not coming", keptKobo, billedKobo });
      assert.deepEqual([owedBackKobo, show(bookingId).ending.owedBackKobo], [quote.owedBackKobo, quote.owedBackKobo], "what was told is what is on the bill");
      costs.set(bookingId, withVat(lines) + keptKobo + billedKobo);
    },
    post() {
      const bookingId = pick(bookings);
      const { arrival, status, nightList } = show(bookingId);
      if (status !== "confirmed" || nightList[0].charge === "posted") return;
      // The first night by itself, and then the other.
      for (const n of [0, 1]) postStay(bookingId, addNights(arrival, n), addNights(arrival, n + 1));
    },
    invoice() {
      const folioId = pick(allBills());
      run("finance.issueInvoice", { folioId, totalKobo: billOf(folioId)["toInvoiceKobo"] });
    },
  };

  function mustBalance(): void {
    const bills = allBills().map(billOf);
    for (const { number, lines, netKobo, vatKobo, totalKobo, paidKobo, dueKobo, payments } of bills) {
      const counting = lines.filter(({ counts }) => counts);
      assert.equal(netKobo, sum(lines.map(({ amountKobo }) => amountKobo)), number);
      assert.equal(vatKobo, sum(lines.map((line) => line.vatKobo)), number);
      assert.deepEqual([totalKobo, totalKobo], [netKobo + vatKobo, withVat(counting)], `${number}: what was moved away comes to nothing`);
      for (const line of counting) {
        // A fee is told with its VAT, which is then taken out of it: rounded once, and so up to a kobo away.
        const roundedAway = Math.abs(line.amountKobo + line.vatKobo - VAT(line.amountKobo));
        assert.ok(roundedAway <= (line.kind.endsWith("fee") ? 1 : 0), `${number}: ${line.kind}`);
      }
      assert.deepEqual([paidKobo, dueKobo], [sum(payments.map(({ amountKobo }: BillLine) => amountKobo)), totalKobo - paidKobo], number);
    }
    assert.equal(sum(bills.map((bill) => bill["totalKobo"])), sum([...costs.values()]) + groupCosts, "all bills are all stays and the group's own charges");
    assert.equal(sum(bills.map((bill) => bill["paidKobo"])), paid, "all money is on a bill, once");
    for (const [bookingId, cost] of costs) assert.equal(show(bookingId).totalKobo, cost, "what a stay costs does not depend on who pays");
    const [received, count, last] = db.prepare("SELECT coalesce(sum(total_kobo), 0), count(*), coalesce(max(n), 0) FROM documents WHERE kind = 'receipt'").raw().get() as number[];
    assert.deepEqual([received, count], [paid, last], "a receipt for all money, and no number missing");
  }

  const outcomes = new Set<string>();
  const buttons = Object.entries(BUTTONS).flatMap(([name, times]) => Array<Button>(times).fill(name as Button));
  mustBalance();
  for (let n = 0; n < PRESSES; n++) {
    const name = pick(buttons);
    let outcome = "done";
    try {
      press[name]();
    } catch (err) {
      if (!(err instanceof Refused)) throw err;
      outcome = err.code;
    }
    outcomes.add(`${name} ${outcome}`);
    try {
      mustBalance();
    } catch (err) {
      throw new Error(`seed ${seed}, press ${n}, ${name}: ${(err as Error).message}`, { cause: err });
    }
  }
  return outcomes;
}

const done = new Set<string>();

test.each([1, 2, 3, 4])("random charges, payments, moves, late fees and group bills always balance, mix %i", async (seed) => {
  for (const outcome of await mix(seed)) done.add(outcome);
}, 120_000);

test("the mixes pressed every button with success", () => {
  for (const name of Object.keys(BUTTONS)) assert.ok(done.has(`${name} done`), [...done].join());
});
