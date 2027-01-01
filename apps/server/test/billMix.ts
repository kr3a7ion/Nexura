import assert from "node:assert/strict";
import type { BillLine } from "@hms/contract/finance/bills";
import { JOURNAL_PARTS, type JournalLine } from "@hms/contract/finance/days";
import { test } from "vitest";
import { journalOf } from "../src/modules/finance/days.ts";
import { atDesk } from "./desk.ts";
import { VAT } from "./groupHotel.ts";
import { Refused } from "./smallHotel.ts";
import { at, openForStays } from "./stayHotel.ts";

const PRESSES = 180;
/** How often each button is pressed. */
const BUTTONS = {
  charge: 5, pay: 5, move: 8, company: 4, end: 2, invoice: 5, receive: 4, withhold: 3, takeBack: 3, credit: 3, writeOff: 7, discount: 4, void: 4, rate: 4, refund: 4, decide: 7, handOver: 2,
  arrive: 11, changeRoom: 5, extend: 3, leaveEarly: 2, checkOut: 6, chargeLate: 3, nextDay: 2, closeDay: 2,
};
type Button = keyof typeof BUTTONS;

const OWED = ["guestLedger", "advanceDeposits", "companies"];
const MONEY = ["cash", "card", "bank", "withholdingTax"];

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
const debit = ({ debitKobo, creditKobo }: JournalLine) => debitKobo - creditKobo;
const withVat = (lines: readonly BillLine[]) => sum(lines.map(({ amountKobo, vatKobo }) => amountKobo + vatKobo));

/**
 * Presses buttons at random, and keeps its own sums of what was told and handed over. After every press each bill must
 * be the sum of its lines and VAT, and all bills together must come to those sums, to the kobo.
 */
async function mix(seed: number): Promise<Set<string>> {
  const { below, pick } = seeded(seed);
  const { server, owner, ownerId, night, plan, standard, stay, holdGroup, pickUp, showGroup, accountId, openAccount, hire, arriving, quoteOf, extend, leaveEarly, priceIn, moveTo, checkOut, roomIds } = await openForStays(8_000_000);
  const { db } = server;
  // Two people, because nobody decides on their own request. The owner gave the other one a password more than a day ago.
  const { personId: managerId } = await hire("MGT");
  db.prepare("UPDATE password_givers SET at = 0").run();
  const { run, read } = atDesk(db, managerId);
  const { run: decide } = atDesk(db, ownerId);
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
  const outcomes = new Set<string>();
  /** What each stay should cost, whoever pays, and the money handed over. */
  const costs = new Map(bookings.map((id) => [id, show(id).totalKobo as number]));
  let groupCosts = 0;
  let paid = 0;
  let refunded = 0;
  let handedOver = 0;
  let takenBack = 0;
  let day = 0;
  /** What each waiting request does to these sums. */
  const waiting = new Map<string, () => () => void>();
  /** `effect` looks at the bill just before the request is decided, and gives what it does if it is approved. */
  function ask(name: string, input: object, effect: () => () => void): void {
    const now = effect();
    const { approvalId } = run(name, input);
    if (approvalId === null) now();
    else waiting.set(approvalId, effect);
  }
  const addCost = (bookingId: string | null, kobo: number) => {
    if (bookingId === null) groupCosts += kobo;
    else costs.set(bookingId, costs.get(bookingId)! + kobo);
  };

  /** A stay in this state. When there is none, any stay, for which the button must then be refused. */
  const pickStay = (status: string) => {
    const those = db.prepare("SELECT id FROM bookings WHERE status = ? ORDER BY id").pluck().all(status) as string[];
    return pick(those.length > 0 ? those : bookings);
  };

  const certificate = () => {
    const n = 1 + below(20);
    return { number: `WHT ${n}`, amountKobo: n * 20_000 };
  };

  const press: Record<Button, (id?: string) => void> = {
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
    end(missing) {
      const bookingId = missing ?? pick(bookings);
      const kind = missing ? "no show" : pick(["cancelled", "no show"]);
      const { quote } = read("reservations.endQuote", { bookingId, kind });
      if (quote === null) return;
      const lines = [...new Set([...billsOf(bookingId), groupBill])].flatMap((id) => billOf(id).lines)
        .filter((line) => line.charge === "posted" && line.bookingId === bookingId);
      const { keptKobo, billedKobo } = quote;
      const { owedBackKobo } = run(kind === "cancelled" ? "reservations.cancelBooking" : "reservations.markNoShow", { bookingId, reason: "Not coming", keptKobo, billedKobo });
      assert.deepEqual([owedBackKobo, show(bookingId).ending.owedBackKobo], [quote.owedBackKobo, quote.owedBackKobo], "what was told is what is on the bill");
      costs.set(bookingId, withVat(lines) + keptKobo + billedKobo);
    },
    arrive() {
      const bookingId = pickStay("confirmed");
      const { guestName } = show(bookingId);
      const room = pick(read("frontOffice.roomsFor", { bookingId }).items.filter(({ isReady }: any) => isReady) as { number: string }[])?.number;
      const input = arriving(bookingId, { room, guest: { name: guestName, phone: "0803 555 2233" }, lowerRoomReason: "Agreed" });
      run("frontOffice.checkIn", input);
      costs.set(bookingId, input.totalKobo);
      paid += sum(input.payments.map(({ amountKobo }: { amountKobo: number }) => amountKobo));
    },
    changeRoom() {
      const bookingId = pickStay("in house");
      const room = pick(Object.keys(roomIds));
      const totalKobo = priceIn(bookingId, room);
      moveTo(bookingId, room);
      costs.set(bookingId, totalKobo);
    },
    extend(overdue) {
      const bookingId = overdue ?? pickStay("in house");
      const nights = 1 + below(2);
      const quote = quoteOf("extendQuote", bookingId, { nights });
      if (!quote) return;
      extend(bookingId, nights);
      addCost(bookingId, quote.addedKobo);
      assert.equal(quote.totalKobo, costs.get(bookingId));
    },
    leaveEarly() {
      const bookingId = pickStay("in house");
      const quote = quoteOf("earlyQuote", bookingId);
      if (!quote) return;
      leaveEarly(bookingId);
      addCost(bookingId, quote.feeKobo - quote.offKobo);
      assert.equal(quote.totalKobo, costs.get(bookingId));
    },
    checkOut() {
      const bookingId = pickStay("in house");
      const [folioId] = billsOf(bookingId);
      const { dueKobo } = billOf(folioId!);
      if (dueKobo > 0 && below(3) > 0) {
        run("finance.takePayment", { folioId, payments: [{ amountKobo: dueKobo, method: "cash" }], dueKobo });
        paid += dueKobo;
      }
      const { owedBackKobo } = checkOut(bookingId, pick([undefined, "The road was flooded"]));
      assert.ok(owedBackKobo >= -dueKobo, "nobody leaves with less than they had");
    },
    chargeLate() {
      const bookingId = pickStay("departed");
      run("finance.postLateCharge", { folioId: billsOf(bookingId)[0], category: "Minibar", description: "Water", unitKobo: 1_000, totalKobo: VAT(1_000) });
      addCost(bookingId, VAT(1_000));
    },
    nextDay() {
      at(++day, "10:00");
    },
    closeDay() {
      const answers = { arrivals: press.end, departures: press.extend, approvals: press.decide };
      for (const { kind, items } of read("finance.openDay", {}).day.blockers as { kind: keyof typeof answers; items: { id: string }[] }[]) {
        for (const { id } of items) answers[kind](id);
      }
      const { day: open, toCharge } = read("finance.openDay", {}).day;
      const charged = () => sum(allBills().flatMap((id) => billOf(id).lines).filter((line) => line.charge === "posted" && line.counts && line.kind === "room").map((line) => withVat([line])));
      const before = charged();
      run("finance.closeDay", { day: open });
      assert.equal(charged() - before, toCharge.amountKobo + toCharge.vatKobo);
    },
    discount() {
      const folioId = pick(allBills());
      const amountKobo = 1 + below(pick([9_000, 200_000]));
      const { bookingId } = billOf(folioId);
      ask("finance.giveDiscount", { folioId, amountKobo, reason: "Loyal guest" }, () => () => addCost(bookingId, -amountKobo));
    },
    void() {
      const folioId = pick(allBills());
      const lines = billOf(folioId).lines.filter(({ counts, charge }) => counts && charge === "posted" && below(4) === 0);
      if (lines.length === 0) return;
      const input = { folioId, lineIds: lines.map(({ id }) => id), totalKobo: withVat(lines), reason: "Posted twice" };
      ask("finance.voidCharge", input, () => () => lines.forEach((line) => addCost(line.bookingId, -withVat([line]))));
    },
    rate() {
      const bookingId = pick(bookings);
      const rateKobo = 300_000 + below(80_000);
      const { totalKobo } = read("reservations.rateQuote", { bookingId, rateKobo }).quote;
      ask("reservations.changeRate", { bookingId, rateKobo, totalKobo, reason: "Agreed by phone" }, () => {
        const nights = allBills().flatMap((id) => billOf(id).lines).filter((line) => line.counts && line.kind === "room" && line.bookingId === bookingId);
        return () => addCost(bookingId, totalKobo - withVat(nights));
      });
    },
    refund() {
      const owed = allBills().filter((id) => billOf(id)["dueKobo"] < 0);
      if (owed.length === 0) return;
      const folioId = pick(owed);
      // Sometimes for more than there is.
      const amountKobo = 1 + below(Math.ceil(-billOf(folioId)["dueKobo"] * 1.2));
      ask("finance.askRefund", { folioId, amountKobo, reason: "Paid too much" }, () => () => { refunded += amountKobo; });
    },
    decide(requestId) {
      const approvalId = requestId ?? pick([...waiting])?.[0];
      const effect = approvalId && waiting.get(approvalId);
      if (!approvalId || !effect) return;
      waiting.delete(approvalId);
      const apply = effect();
      const { status } = decide("approvals.approve", { approvalId });
      if (status === "approved") apply();
      else outcomes.add("decide too late");
    },
    handOver() {
      const { items } = read("finance.refundsToPay", {});
      if (items.length === 0) return;
      const { id, method, amountKobo } = pick(items as { id: string; method: string; amountKobo: number }[]);
      run("finance.markRefundPaid", { refundId: id, method, reference: method === "cash" ? "" : "REF" });
      handedOver += amountKobo;
    },
    /** A company pays a part of some of its bills, some of it as tax withheld. */
    receive() {
      const accountId = pick(accounts);
      const owed = (read("finance.accounts", {}).items as { id: string; bills: { folioId: string; dueKobo: number }[] }[]).find(({ id }) => id === accountId)!.bills.filter(() => below(3) > 0);
      if (owed.length === 0) return;
      // Sometimes for a kobo too much.
      const bills = owed.map(({ folioId, dueKobo }) => ({ folioId, dueKobo, paidKobo: 1 + below(Math.max(1, dueKobo + 1)), withheldKobo: below(3) === 0 ? below(Math.ceil(Math.max(1, dueKobo / 8))) : 0 }));
      const money = sum(bills.map(({ paidKobo }) => paidKobo));
      const withheldKobo = sum(bills.map((bill) => bill.withheldKobo));
      run("finance.receiveOnAccount", {
        accountId, bills, payments: [{ amountKobo: money, method: "transfer", reference: "TRF" }], certificate: withheldKobo > 0 ? certificate() : null,
      });
      paid += money + withheldKobo;
    },
    withhold() {
      const owing = allBills().filter((id) => billOf(id)["accountId"] !== null && billOf(id)["dueKobo"] > 0);
      if (owing.length === 0) return;
      const folioId = pick(owing);
      const amountKobo = 1 + below(Math.min(billOf(folioId)["dueKobo"], 90_000));
      ask("finance.recordWithheld", { folioId, amountKobo, certificate: certificate(), reason: "Certificate came" }, () => () => { paid += amountKobo; });
    },
    takeBack() {
      const taxes = allBills().flatMap((folioId) => billOf(folioId)["payments"].filter(({ method }: any) => method === "tax withheld").map(({ id, amountKobo }: any) => ({ folioId, paymentId: id, amountKobo })));
      if (taxes.length === 0) return;
      const { amountKobo, ...tax } = pick(taxes);
      ask("finance.takeBackWithheld", { ...tax, reason: "Typed wrong" }, () => () => { takenBack += amountKobo; });
    },
    credit() {
      const open = read("finance.invoices", { limit: 200 }).items as { id: string; number: string; folioId: string }[];
      if (open.length === 0) return;
      const { id, number, folioId } = pick(open);
      const lines = billOf(folioId).lines.filter(({ invoiceNumber }) => invoiceNumber === number && below(2) === 0);
      if (withVat(lines) <= 0) return;
      run("finance.creditInvoice", { invoiceId: id, lineIds: lines.map((line) => line.id), totalKobo: withVat(lines), reason: "Wrong company" });
    },
    writeOff() {
      const owing = allBills().filter((id) => billOf(id)["dueKobo"] > 0);
      if (owing.length === 0) return;
      const folioId = pick(owing);
      const { bookingId, dueKobo } = billOf(folioId);
      // Sometimes for more than what was charged.
      const amountKobo = 1 + below(Math.min(dueKobo, 300_000));
      ask("finance.writeOff", { folioId, amountKobo, reason: "Will not pay" }, () => () => addCost(bookingId, -amountKobo));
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
      for (const line of counting.filter(({ kind }) => kind !== "write-off")) {
        // A fee and a discount are told with their VAT, which is then taken out of it: rounded once, and so up to a kobo away.
        const roundedAway = Math.abs(line.amountKobo + line.vatKobo - VAT(line.amountKobo));
        assert.ok(roundedAway <= (line.kind.endsWith("fee") || line.kind === "discount" ? 1 : 0), `${number}: ${line.kind}`);
      }
      assert.ok(sum(lines.filter(({ charge, invoiceNumber, kind }) => charge === "posted" && invoiceNumber === null && kind !== "write-off").map((line) => withVat([line]))) >= 0, `${number}: never below zero`);
      assert.deepEqual([paidKobo, dueKobo], [sum(payments.map(({ amountKobo }: BillLine) => amountKobo)), totalKobo - paidKobo], number);
    }
    for (const { number, invoices, lines, paidKobo } of bills) {
      const settledKobo = paidKobo - withVat(lines.filter(({ kind }) => kind === "write-off"));
      let left = settledKobo;
      for (const invoice of invoices) {
        const totalKobo = withVat(lines.filter(({ invoiceNumber }) => invoiceNumber === invoice.number));
        assert.equal(invoice.totalKobo - invoice.creditedKobo, totalKobo, `${invoice.number} is what it was, less its credit notes`);
        assert.deepEqual([invoice.settledKobo, invoice.dueKobo], [Math.max(0, Math.min(left, totalKobo)), totalKobo - Math.max(0, Math.min(left, totalKobo))], number);
        left -= totalKobo;
      }
    }
    assert.equal(sum(bills.map((bill) => bill["totalKobo"])), sum([...costs.values()]) + groupCosts, "all bills are all stays and the group's own charges");
    assert.equal(sum(bills.map((bill) => bill["paidKobo"])), paid - refunded - takenBack, "all money is on a bill, once, or was given back");
    assert.deepEqual(db.prepare("SELECT coalesce(sum(amount_kobo), 0), coalesce(sum(amount_kobo) FILTER (WHERE paid_at IS NOT NULL), 0) FROM refunds").raw().get(), [refunded, handedOver]);
    const [strangers] = db.prepare(`
      SELECT count(*) FROM payment_allocations a WHERE refund_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM payment_allocations WHERE payment_id = a.payment_id AND folio_id = a.folio_id AND amount_kobo > 0 AND rowid < a.rowid)`).raw().get() as [number];
    assert.equal(strangers, 0, "money goes back only from the bill that it was paid on");
    const { items } = read("reservations.bookings", { from: night(0), nights: 14, limit: 200 });
    assert.deepEqual(new Map(items.map(({ id, totalKobo }: { id: string; totalKobo: number }) => [id, totalKobo])), costs, "what a stay costs does not depend on who pays");
    for (const { id, owedKobo, ages } of read("finance.accounts", {}).items) {
      assert.equal(sum(Object.values(ages)), owedKobo);
      const { statement } = read("finance.statement", { accountId: id, from: night(0), until: night(20) });
      const posted = sum(bills.filter((bill) => bill["accountId"] === id).map(({ lines, paidKobo }) => withVat(lines.filter(({ charge }) => charge === "posted")) - paidKobo));
      assert.equal(statement.closingKobo, posted, "the statement is the bills");
    }
    const [received, count, last] = db.prepare("SELECT coalesce(sum(total_kobo), 0), count(*), coalesce(max(n), 0) FROM documents WHERE kind = 'receipt'").raw().get() as number[];
    assert.deepEqual([received, count], [paid, last], "a receipt for all money, and no number missing");
  }

  /** The journals of the closed days and the open one, against the bills and what was handed over. */
  function booksMustAgree(): void {
    const { day: open } = read("finance.openDay", {});
    const closed = read("finance.closedDays", { limit: 200 }).items as { day: string; journal: JournalLine[] }[];
    const journals = [open, ...closed] as typeof closed;
    for (const { day, journal } of journals) {
      for (const part of JOURNAL_PARTS) assert.equal(sum(journal.filter((line) => line.part === part).map(debit)), 0, `${day}: ${part}`);
      const now = journalOf(db, day).filter(({ part }) => part !== "deposits");
      assert.deepEqual(now, journal.filter(({ part }) => part !== "deposits"), `${day}: what is closed stays as it was`);
    }
    const all = journals.flatMap(({ journal }) => journal);
    const on = (accounts: readonly string[]) => sum(all.filter(({ account }) => accounts.includes(account)).map(debit));
    // A guest who left while earlier days are open has nights that count on days still to come.
    const posted = allBills().flatMap((id) => billOf(id).lines).filter(({ charge, kind, night }) => charge === "posted" && !(kind === "room" && night! > open.day));
    assert.equal(on(MONEY), paid - handedOver - takenBack, "the money in the till and the bank");
    assert.equal(on(["refundsToPay"]), handedOver - refunded, "what was promised back");
    assert.equal(on(OWED), withVat(posted) - (paid - refunded - takenBack), "what is owed");
  }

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
      if (name === "closeDay" || n === PRESSES - 1) booksMustAgree();
    } catch (err) {
      throw new Error(`seed ${seed}, press ${n}, ${name}: ${(err as Error).message}`, { cause: err });
    }
  }
  return outcomes;
}

/** The tests are in a few files, so that they run side by side. */
export function testMixes(...seeds: readonly number[]): void {
  const done = new Set<string>();
  test.each(seeds)("random stays, charges, payments, moves, late fees, corrections and group bills always balance, mix %i", async (seed) => {
    for (const outcome of await mix(seed)) done.add(outcome);
  });
  test("the mixes pressed every button with success", () => {
    assert.deepEqual(Object.keys(BUTTONS).filter((name) => !done.has(`${name} done`)), []);
    assert.ok(done.has("decide too late"));
  });
}
