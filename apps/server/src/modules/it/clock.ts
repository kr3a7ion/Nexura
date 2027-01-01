import * as contract from "@hms/contract/it/clock";
import { clockChange } from "../../jobs/watchClock.ts";
import { handlePrepared } from "../../runner/handler.ts";
import { answer } from "../../runner/reader.ts";
import { proveOwn, shortenTimes, type Prove } from "../people/public.ts";

const MINUTE_MS = 60_000;
/** Further away than this, a wrong date is likelier than a hotel that was shut. */
const MONTH_MS = 31 * 24 * 60 * MINUTE_MS;
/** How long someone may look at the screen before they answer. */
const TO_ANSWER_MS = 10 * MINUTE_MS;

export const confirmClock = (prove: Prove) => handlePrepared(
  contract.confirmClock,
  ({ password }, caller) => proveOwn(prove, caller, password),
  ({ pcTime: told }, { db, clock, person, changed, refuse }) => {
    const { isSure, isDaySure, now, pcTime } = clock.read();
    if (isSure) throw refuse("NOT_IN_DOUBT", "The server is sure of the time.");
    if (Math.abs(pcTime - told) > TO_ANSWER_MS) {
      throw refuse("CLOCK_CHANGED", "The time on the server computer has changed. Look at it again.", { details: { pcTime } });
    }
    // While the server knows the time, the computer's is wrong. Nor can it be earlier than the last time the server knew.
    if (person.role !== "MGT" && (isDaySure || pcTime < now || pcTime > now + MONTH_MS)) {
      throw refuse("NOT_YOURS", "The server expects another time. Set the clock of the server computer. If it is right, a manager confirms it.");
    }
    clock.confirm();
    shortenTimes(db, pcTime);
    changed(clockChange(clock.read()));
    return {};
  },
);

export const clockReaders = [answer(contract.clock, (_query, { clock }) => clock.read())];
