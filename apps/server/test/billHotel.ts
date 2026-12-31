import { bill as billRead, document as documentRead } from "@hms/contract/finance/bills";
import { nightsBetween } from "../src/kernel/nights.ts";
import { immediateTransaction } from "../src/kernel/tx.ts";
import { postExtras, postNights } from "../src/modules/finance/public.ts";
import { openForGroups, VAT } from "./groupHotel.ts";
import type { Browser } from "./hotel.ts";

/** The hotel of the group tests, with someone from Finance at a desk, and a company that may owe ₦500,000. */
export async function openForBills(creditLimitKobo = 50_000_000) {
  const hotel = await openForGroups();
  const { server, owner, ownerId, desk, reserve, show } = hotel;
  const { desk: finance } = await hotel.hire("FIN");
  const openAccount = async (choices: object = {}) =>
    (await finance.do("finance.openAccount", { name: "Zuma Ltd", contact: "Mrs Bola Ajayi", creditLimitKobo, ...choices })).accountId as string;
  const accountId = await openAccount();

  const billOf = async (folioId: string) => billRead.result.parse((await owner.read(`finance/bill?folioId=${folioId}`)).body).bill!;
  const documentOf = async (id: string) => documentRead.result.parse((await owner.read(`finance/document?documentId=${id}`)).body).document as any;
  const ownBill = async (bookingId: string) => billOf((await show(bookingId)).bills[0].folioId);
  const chargeFor = (folioId: string, unitKobo: number, rest: object = {}) =>
    ({ folioId, category: "Restaurant", description: "Dinner", unitKobo, totalKobo: VAT(unitKobo), ...rest });
  const charge = (folioId: string, unitKobo: number, rest?: object, who: Browser = desk) => who.do("finance.postCharge", chargeFor(folioId, unitKobo, rest));
  const pay = async (folioId: string, ...amounts: number[]) => owner.do("finance.takePayment", {
    folioId, payments: amounts.map((amountKobo) => ({ amountKobo, method: "cash" })), dueKobo: (await billOf(folioId)).dueKobo,
  });
  /** What a screen sends to move lines: some of a bill, or all of it. */
  const linesOn = async (folioId: string, pick: (line: Awaited<ReturnType<typeof billOf>>["lines"][number]) => boolean = () => true) => {
    const lines = (await billOf(folioId)).lines.filter((line) => line.counts && pick(line));
    return { lineIds: lines.map(({ id }) => id), totalKobo: lines.reduce((sum, { amountKobo, vatKobo }) => sum + amountKobo + vatKobo, 0) };
  };
  const toCompany = async (bookingId: string, choices: object = {}) => ({
    bookingId, accountId, reference: "PO-77", ...await linesOn((await show(bookingId)).bills[0].folioId), ...choices,
  });
  const stay = async (choices?: Record<string, unknown>) => {
    const { bookingId } = await reserve(choices);
    return { bookingId, folioId: (await show(bookingId)).bills[0].folioId as string };
  };

  /** Checking in, closing the day and checking out come in Part 8. This is what they will do to the bill. */
  const post = (work: (context: Parameters<typeof postNights>[0]) => void) => immediateTransaction(server.db, () =>
    work({ db: server.db, now: Date.now(), person: { personId: ownerId } as never, changed: () => {} }));
  const postStay = (bookingId: string, from: string, until: string) => post((context) => {
    postExtras(context, bookingId);
    postNights(context, bookingId, nightsBetween(from, until));
  });
  return { ...hotel, finance, accountId, openAccount, billOf, documentOf, ownBill, chargeFor, charge, pay, linesOn, toCompany, stay, post, postStay };
}
