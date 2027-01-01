import { approvers, forBill, waiting } from "./approvals/approvals.ts";
import { accountNames, accounts, statement } from "./finance/accounts.ts";
import { bill, document, documents } from "./finance/bills.ts";
import { closedDays, openDay } from "./finance/days.ts";
import { refundsToPay } from "./finance/corrections.ts";
import { invoices } from "./finance/invoices.ts";
import { journal, journalExports, ledgerAccounts } from "./finance/journal.ts";
import { earlyQuote, extendQuote, rooms as roomStates, roomsFor, today } from "./frontOffice/reads.ts";
import { guest, guests } from "./guests/guests.ts";
import { closedRequests, openRequests, wakeUps } from "./guestRequests/requests.ts";
import { inspections, rooms as cleaningRooms, staff as cleaningStaff } from "./housekeeping/cleaning.ts";
import { alerts, doNotDisturb, doNotDisturbLog, entries } from "./housekeeping/doNotDisturb.ts";
import { foundItems, keptForGuest, toWitness } from "./housekeeping/lostFound.ts";
import { backups } from "./it/backups.ts";
import { clock } from "./it/clock.ts";
import { devices } from "./it/devices.ts";
import { me, roles, staff } from "./people/reads.ts";
import { availability, closures } from "./property/closures.ts";
import { quote, rateCalendar, ratePlans } from "./property/rates.ts";
import { rooms, roomTypes } from "./property/roomTypes.ts";
import { taxes } from "./property/tax.ts";
import type { Read } from "./read.ts";
import { group, groupQuote, groups, holds } from "./reservations/groups.ts";
import { booking, bookings, endQuote, rateQuote, search, toAssign } from "./reservations/reads.ts";
import { waitlist } from "./reservations/waitlist.ts";
import { keys } from "./security/keys.ts";
import { hotel } from "./settings/hotel.ts";
import { desk, desks, tablet } from "./signature/signing.ts";
import { backupsIn } from "./setup/restore.ts";
import { start } from "./setup/setup.ts";

/** Everything a screen can read, apart from the live stream and the server's health. */
export const reads: readonly Read[] = [
  start, backupsIn, me, staff, roles, devices, clock, backups, hotel,
  roomTypes, rooms, ratePlans, rateCalendar, quote, availability, closures, taxes,
  bookings, booking, search, toAssign, endQuote, rateQuote, groups, group, groupQuote, holds, waitlist, guests, guest,
  today, roomStates, roomsFor, extendQuote, earlyQuote, keys, desks, desk, tablet,
  openRequests, closedRequests, wakeUps, foundItems, keptForGuest, toWitness,
  cleaningRooms, inspections, cleaningStaff, doNotDisturb, doNotDisturbLog, entries, alerts,
  bill, documents, document, accounts, accountNames, statement, invoices, refundsToPay, openDay, closedDays, journal, ledgerAccounts, journalExports, waiting, forBill, approvers,
];
