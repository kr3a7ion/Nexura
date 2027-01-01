// Closing the day, and what each closed day came to.
import { z } from "zod";
import { command } from "../command.ts";
import { Night } from "../property/fields.ts";
import { NOTHING, PAGE, pageOf, read } from "../read.ts";

export const DAY_SCREENS = ["night-audit", "daily-summary", "accounting-export", "rp-daily", "rp-revenue"];

/** The accounts of the journal. `finance.ledgerAccounts` has the code of each in the hotel's own books. */
export const LEDGER_ACCOUNTS = [
  "cash", "card", "bank",
  /** What guests and groups owe. */
  "guestLedger",
  /** What companies owe. */
  "companies",
  /** Paid for stays that have not begun. The hotel owes it until then. */
  "advanceDeposits",
  /** Withheld by companies. The hotel takes it off its own income tax. */
  "withholdingTax",
  /** Approved, and not handed over yet. */
  "refundsToPay",
  "vat", "rooms", "restaurant", "bar", "laundry", "other", "cancellations", "discounts",
  /** Owed, and given up. */
  "writeOffs",
] as const;
export const JOURNAL_PARTS = ["charges", "payments", "refunds", "deposits"] as const;

export const JournalLine = z.object({
  /** Each part balances by itself. */
  part: z.enum(JOURNAL_PARTS),
  account: z.enum(LEDGER_ACCOUNTS),
  /** One of the two is zero. */
  debitKobo: z.int(),
  creditKobo: z.int(),
});
export type JournalLine = z.infer<typeof JournalLine>;

const Blocker = z.object({
  kind: z.enum(["arrivals", "departures", "approvals"]),
  /** Bookings, or requests. */
  items: z.array(z.object({ id: z.string(), label: z.string() })),
});
export type Blocker = z.infer<typeof Blocker>;

/**
 * Charges the night to everyone in the house, writes the day's journal and opens the next day. Possible from midnight
 * at the end of the day. Nothing can be added to a closed day: what is put right later counts on the open one.
 */
export const closeDay = command({
  name: "finance.closeDay",
  screens: ["night-audit"],
  needsToday: true,
  input: z.strictObject({ /** The day the screen showed as open. So nobody closes two by pressing twice. */ day: Night }),
  result: z.object({ /** The day that is open now. */ businessDate: z.string() }),
  refusals: {
    /** After someone confirmed the server's clock, a manager closes the next day. */ NOT_YOURS: 403,
    ALREADY_CLOSED: 409, TOO_EARLY: 409, /** `details.blockers` is what has to be done first. */ BLOCKED: 409,
  },
});

const Figures = {
  rooms: z.object({ sold: z.int(), toSell: z.int() }),
  journal: z.array(JournalLine),
};

export const openDay = read({
  name: "finance.openDay",
  screens: DAY_SCREENS,
  query: NOTHING,
  result: z.object({
    /** Null before the hotel is set up. */
    day: z.object({
      day: z.string(),
      closesFrom: z.int(),
      /** Someone confirmed the server's clock, so only a manager can close this day. */
      waitsForManager: z.boolean(),
      /** How many later days have ended as well. Above 0, managers and Finance see a warning. */
      daysBehind: z.int(),
      blockers: z.array(Blocker),
      /** What closing it adds to the bills. It is not in the journal yet. */
      toCharge: z.object({ nights: z.int(), amountKobo: z.int(), vatKobo: z.int() }),
      ...Figures,
    }).nullable(),
  }),
});

/** The newest first. */
export const closedDays = read({
  name: "finance.closedDays",
  screens: DAY_SCREENS,
  query: PAGE,
  result: pageOf(z.object({
    day: z.string(), closedAt: z.int(), closedBy: z.string(),
    /** Closed after the next day had ended too. */
    isLate: z.boolean(),
    /** What guests, groups and companies owed for what was charged by then. */
    owedKobo: z.int(),
    ...Figures,
  })),
});
