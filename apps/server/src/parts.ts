import type { Audience, Command } from "@hms/contract/command";
import { commands } from "@hms/contract/commands";
import { TOPICS } from "@hms/contract/live";
import type { Read } from "@hms/contract/read";
import { reads } from "@hms/contract/reads";
import { tidy } from "./jobs/tidy.ts";
import type { Lock } from "./adapters/locks/lock.ts";
import { createPretendLock } from "./adapters/locks/pretendLock.ts";
import type { JobHandlers } from "./jobs/worker.ts";
import { openClock, type Clock } from "./kernel/clock.ts";
import type { Db } from "./kernel/db.ts";
import { approvalHandlers } from "./modules/approvals/commands/approvals.ts";
import { approvalReaders } from "./modules/approvals/queries.ts";
import { backupHandlers } from "./modules/backups/commands.ts";
import { backupReaders } from "./modules/backups/queries.ts";
import { restore } from "./modules/backups/restore.ts";
import { companyHandlers, recordWithheld, takeBackWithheld } from "./modules/finance/commands/accounts.ts";
import { billHandlers } from "./modules/finance/commands/bills.ts";
import { closeDay } from "./modules/finance/commands/closeDay.ts";
import { correctionHandlers, giveDiscount, voidCharge, writeOff } from "./modules/finance/commands/corrections.ts";
import { journalHandlers } from "./modules/finance/commands/journal.ts";
import { financeReaders } from "./modules/finance/queries.ts";
import { arrivingHandlers } from "./modules/frontOffice/commands/arriving.ts";
import { askToSign, showCard } from "./modules/frontOffice/commands/cards.ts";
import { leavingHandlers } from "./modules/frontOffice/commands/leaving.ts";
import { stayingHandlers } from "./modules/frontOffice/commands/staying.ts";
import { frontOfficeReaders } from "./modules/frontOffice/queries.ts";
import { requestHandlers } from "./modules/guestRequests/commands.ts";
import { requestReaders } from "./modules/guestRequests/queries.ts";
import { watchWakeUps } from "./modules/guestRequests/watchWakeUps.ts";
import { guestHandlers } from "./modules/guests/commands/guests.ts";
import { guestReaders } from "./modules/guests/queries.ts";
import { cleaningHandlers } from "./modules/housekeeping/commands/cleaning.ts";
import { askToEnter, doNotDisturbHandlers } from "./modules/housekeeping/commands/doNotDisturb.ts";
import { lostFoundHandlers } from "./modules/housekeeping/commands/lostFound.ts";
import { housekeepingReaders } from "./modules/housekeeping/queries.ts";
import { watchGuests } from "./modules/housekeeping/watchGuests.ts";
import { clockReaders, confirmClock } from "./modules/it/clock.ts";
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
import { keyHandlers } from "./modules/security/commands/keys.ts";
import { keyReaders } from "./modules/security/queries.ts";
import { tellLock } from "./modules/security/tellLock.ts";
import { signingHandlers } from "./modules/signature/commands/signing.ts";
import { endSigning } from "./modules/signature/endSigning.ts";
import { signingReaders } from "./modules/signature/queries.ts";
import { createTabletAccess } from "./modules/signature/tabletAccess.ts";
import { hotelHandlers } from "./modules/settings/commands/hotel.ts";
import { setHotelName } from "./modules/settings/commands/setHotelName.ts";
import { settingsReaders } from "./modules/settings/queries.ts";
import { setupHandlers, setupReaders } from "./modules/setup/setup.ts";
import type { Access } from "./runner/access.ts";
import type { Handler } from "./runner/handler.ts";
import type { Reader } from "./runner/reader.ts";

/** What the server is made of. Tests can start it with other parts; no setting can. */
export interface Parts {
  clock: (db: Db) => Clock;
  access: (db: Db, now: () => number) => Access;
  declared: readonly Command[];
  handlers: readonly Handler[];
  reads: readonly Read[];
  readers: readonly Reader[];
  topics: Readonly<Record<string, Audience>>;
  jobs: JobHandlers;
  heartbeatMs: number;
}

/** All three are given only by tests: passwords and waits would otherwise be slow, and a lock must be able to fail. */
export function createParts(passwords: Passwords = createPasswords(), wait: Wait = reallyWait, lock: Lock = createPretendLock()): Parts {
  const prove = createProve(passwords, wait);
  return {
    clock: openClock,
    access: (db, now) => ({ ...createAccess(db, now), tabletOf: createTabletAccess(db) }),
    declared: commands,
    handlers: [
      ...setupHandlers(passwords),
      ...signInHandlers(passwords, prove),
      ...resetCodeHandlers(passwords, prove),
      ...accountHandlers(passwords),
      ...roleHandlers,
      ...deviceHandlers,
      confirmClock(prove),
      ...backupHandlers(prove),
      restore,
      setHotelName,
      ...hotelHandlers,
      ...roomTypeHandlers,
      ...rateHandlers,
      ...closureHandlers,
      setTax,
      ...bookingHandlers,
      ...endingHandlers,
      ...groupHandlers,
      ...arrivingHandlers,
      askToSign,
      showCard,
      ...signingHandlers,
      ...stayingHandlers,
      ...leavingHandlers,
      ...keyHandlers,
      ...cleaningHandlers,
      ...doNotDisturbHandlers,
      ...lostFoundHandlers,
      ...requestHandlers,
      ...billingHandlers,
      ...billHandlers,
      ...companyHandlers,
      ...correctionHandlers,
      closeDay,
      ...journalHandlers,
      changeRate,
      askRefund,
      ...approvalHandlers([giveDiscount, voidCharge, writeOff, recordWithheld, takeBackWithheld, changeRate, askRefund, askToEnter]),
      ...waitlistHandlers,
      ...guestHandlers,
      mergeGuests,
    ],
    reads,
    readers: [...setupReaders, ...peopleReaders, ...deviceReaders, ...clockReaders, ...backupReaders, ...settingsReaders, ...propertyReaders, ...reservationReaders, ...frontOfficeReaders, ...keyReaders, ...housekeepingReaders, ...requestReaders, ...signingReaders, ...guestReaders, ...financeReaders, ...approvalReaders],
    topics: TOPICS,
    jobs: { tidy, extendClosures, endHolds, endSigning, watchGuests, watchWakeUps, tellLock: tellLock(lock) },
    heartbeatMs: 15_000,
  };
}
