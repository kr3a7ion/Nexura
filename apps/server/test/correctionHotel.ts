import type { waiting } from "@hms/contract/approvals/approvals";
import type { z } from "zod";
import { openForBills } from "./billHotel.ts";
import type { Browser } from "./hotel.ts";

type Shown = z.output<typeof waiting.result>["items"][number];

/** The hotel of the bill tests, a day old, with a manager who may decide on everyone's requests. */
export async function openForCorrections(creditLimitKobo?: number) {
  const hotel = await openForBills(creditLimitKobo);
  const { server, desk, billOf, linesOn } = hotel;
  const { desk: manager, ...managerAccount } = await hotel.hire("MGT", "manager");
  hotel.aDayPasses();
  const ask = async (name: string, input: object, who: Browser = desk) => (await who.do(name, input)).approvalId as string | null;
  const approve = (approvalId: string | null, who: Browser = manager) => who.do("approvals.approve", { approvalId });
  const discount = (folioId: string, amountKobo: number, who?: Browser) => ask("finance.giveDiscount", { folioId, amountKobo, reason: "Loyal guest" }, who);
  const voidOf = async (folioId: string, pick?: Parameters<typeof linesOn>[1]) => ({ folioId, ...await linesOn(folioId, (line) => line.charge === "posted" && (pick?.(line) ?? true)), reason: "Posted twice" });
  const refund = (folioId: string, amountKobo: number, who?: Browser) => ask("finance.askRefund", { folioId, amountKobo, reason: "Paid too much" }, who);
  const rate = async (bookingId: string, rateKobo: number, choices: object = {}) => {
    const { quote } = (await desk.read(`reservations/rateQuote?bookingId=${bookingId}&rateKobo=${rateKobo}`)).body;
    return { bookingId, rateKobo, totalKobo: quote.totalKobo, reason: "Agreed by phone", ...choices };
  };
  const requests = async (folioId: string) => (await desk.read(`approvals/forBill?folioId=${folioId}`)).body.items as Shown[];
  const waitingFor = async (who: Browser) => (await who.read("approvals/waiting")).body.items as Shown[];
  const setInHouse = (bookingId: string) => { server.db.prepare("UPDATE bookings SET status = 'in house' WHERE id = ?").run(bookingId); };
  const moneyOf = async (folioId: string) => { const { totalKobo, paidKobo, dueKobo } = await billOf(folioId); return [totalKobo, paidKobo, dueKobo]; };
  return { ...hotel, manager, managerAccount, ask, approve, discount, voidOf, refund, rate, requests, waitingFor, setInHouse, moneyOf };
}
