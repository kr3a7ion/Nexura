import type { Audience, Command } from "@hms/contract/command";
import { commands } from "@hms/contract/commands";
import { TOPICS } from "@hms/contract/live";
import type { Read } from "@hms/contract/read";
import { reads } from "@hms/contract/reads";
import { tidy } from "./jobs/tidy.ts";
import type { JobHandlers } from "./jobs/worker.ts";
import type { Db } from "./kernel/db.ts";
import { approvalHandlers } from "./modules/approvals/commands/approvals.ts";
import { approvalReaders } from "./modules/approvals/queries.ts";
import { companyHandlers } from "./modules/finance/commands/accounts.ts";
import { billHandlers } from "./modules/finance/commands/bills.ts";
import { correctionHandlers, giveDiscount, voidCharge } from "./modules/finance/commands/corrections.ts";
import { financeReaders } from "./modules/finance/queries.ts";
import { guestHandlers } from "./modules/guests/commands/guests.ts";
import { guestReaders } from "./modules/guests/queries.ts";
import { deviceHandlers, deviceReaders } from "./modules/it/devices.ts";
import { createAccess } from "./modules/people/access.ts";
import { accountHandlers } from "./modules/people/commands/accounts.ts";
import { resetCodeHandlers } from "./modules/people/commands/resetCode.ts";
import { roleHandlers } from "./modules/people/commands/roles.ts";
import { signInHandlers } from "./modules/people/commands/signIn.ts";
import { createPasswords, type Passwords } from "./modules/people/passwords.ts";
import { peopleReaders } from "./modules/people/queries.ts";
import { createProve, reallyWait, type Wait } from "./modules/people/tries.ts";
import { extendClosures } from "./modules/property/closures.ts";
import { closureHandlers } from "./modules/property/commands/closures.ts";
import { rateHandlers } from "./modules/property/commands/rates.ts";
import { roomTypeHandlers } from "./modules/property/commands/roomTypes.ts";
import { setTax } from "./modules/property/commands/tax.ts";
import { propertyReaders } from "./modules/property/queries.ts";
import { billingHandlers } from "./modules/reservations/commands/billing.ts";
import { bookingHandlers } from "./modules/reservations/commands/bookings.ts";
import { askRefund, changeRate } from "./modules/reservations/commands/corrections.ts";
import { endingHandlers } from "./modules/reservations/commands/endings.ts";
import { groupHandlers } from "./modules/reservations/commands/groups.ts";
import { mergeGuests } from "./modules/reservations/commands/mergeGuests.ts";
import { waitlistHandlers } from "./modules/reservations/commands/waitlist.ts";
import { endHolds } from "./modules/reservations/endHolds.ts";
import { reservationReaders } from "./modules/reservations/queries.ts";
import { hotelHandlers } from "./modules/settings/commands/hotel.ts";
import { setHotelName } from "./modules/settings/commands/setHotelName.ts";
import { settingsReaders } from "./modules/settings/queries.ts";
import { setupHandlers, setupReaders } from "./modules/setup/setup.ts";
import type { Access } from "./runner/access.ts";
import type { Handler } from "./runner/handler.ts";
import type { Reader } from "./runner/reader.ts";

/** What the server is made of. Tests can start it with other parts; no setting can. */
export interface Parts {
  access: (db: Db) => Access;
  declared: readonly Command[];
  handlers: readonly Handler[];
  reads: readonly Read[];
  readers: readonly Reader[];
  topics: Readonly<Record<string, Audience>>;
  jobs: JobHandlers;
  heartbeatMs: number;
}

/** `passwords` and `wait` are given only by tests, which would otherwise be slow. */
export function createParts(passwords: Passwords = createPasswords(), wait: Wait = reallyWait): Parts {
  const prove = createProve(passwords, wait);
  return {
    access: createAccess,
    declared: commands,
    handlers: [
      ...setupHandlers(passwords),
      ...signInHandlers(passwords, prove),
      ...resetCodeHandlers(passwords, prove),
      ...accountHandlers(passwords),
      ...roleHandlers,
      ...deviceHandlers,
      setHotelName,
      ...hotelHandlers,
      ...roomTypeHandlers,
      ...rateHandlers,
      ...closureHandlers,
      setTax,
      ...bookingHandlers,
      ...endingHandlers,
      ...groupHandlers,
      ...billingHandlers,
      ...billHandlers,
      ...companyHandlers,
      ...correctionHandlers,
      changeRate,
      askRefund,
      ...approvalHandlers([giveDiscount, voidCharge, changeRate, askRefund]),
      ...waitlistHandlers,
      ...guestHandlers,
      mergeGuests,
    ],
    reads,
    readers: [...setupReaders, ...peopleReaders, ...deviceReaders, ...settingsReaders, ...propertyReaders, ...reservationReaders, ...guestReaders, ...financeReaders, ...approvalReaders],
    topics: TOPICS,
    jobs: { tidy, extendClosures, endHolds },
    heartbeatMs: 15_000,
  };
}
