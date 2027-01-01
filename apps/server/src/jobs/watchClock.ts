import type { Logger } from "pino";
import { keepClock, type Clock, type ClockState, type Jump } from "../kernel/clock.ts";
import type { Change } from "../runner/changes.ts";
import type { JobHandler } from "./worker.ts";

/** Everyone who is signed in hears of it, and the audit log keeps it. */
export const clockChange = ({ now, pcTime, isSure }: ClockState): Change =>
  ({ topic: "hotel", record: "clock", id: "clock", version: now, before: null, after: { pcTime, isSure } });

const clockJump = ({ from, to }: Jump): Change =>
  ({ topic: "hotel", record: "clock", id: "clock", version: to, before: { now: from }, after: { pcTime: to, isSure: true } });

export const watchClock = (clock: Clock, log: Logger): JobHandler => ({
  everyMs: 60_000,
  async run(_data, { db, save }) {
    const state = clock.read();
    save((changed) => {
      for (const jump of clock.takeJumps()) {
        changed(clockJump(jump));
        log.warn({ from: new Date(jump.from), to: new Date(jump.to) }, "the clock of this computer jumped, or the server was off");
      }
      if (!keepClock(db, state)) return;
      changed(clockChange(state));
      const { now, pcTime } = state;
      if (!state.isSure) log.warn({ pcTime: new Date(pcTime), expected: new Date(now) }, "the clock of this computer may be wrong");
    });
  },
});
