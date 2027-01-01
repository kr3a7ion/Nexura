// Commands and reads without the network, for tests that need thousands of them, or two programs at once. It must not
// load vitest, because a program that a test starts uses it too.
import type { Role } from "@hms/contract/people/departments";
import type { Db } from "../src/kernel/db.ts";
import type { Identity } from "../src/runner/access.ts";
import { immediateTransaction } from "../src/kernel/tx.ts";
import { createParts } from "../src/parts.ts";
import { Refused } from "./smallHotel.ts";
import { sureClock } from "./testParts.ts";

const { handlers, readers } = createParts();

/** Someone who sends commands straight to the code that carries them out. `role` and `level` count only where that code asks for them. */
export function atDesk(db: Db, personId: string, role: Role = "MGT", level: Identity["level"] = "Manager") {
  const context = {
    db, clock: sureClock, person: { personId, role, level } as never, tablet: null as never, sessionId: null, deviceId: null, changed: () => {}, addJob: () => {}, actAs: () => {}, openRestored: () => {}, setCookie: () => {},
    refuse: (code: string, message: string, extra?: { details?: unknown }) => new Refused(code, message, extra?.details) as never,
  };
  /** Does it, or throws Refused and changes nothing. */
  const run = (name: string, input: unknown): any => {
    const { command, run } = handlers.find((each) => each.command.name === name)!;
    return immediateTransaction(db, () => command.result.parse(run(command.input.parse(input), { ...context, now: Date.now() }, undefined)));
  };
  const read = (name: string, query: unknown): any => {
    const { read, run } = readers.find((each) => each.read.name === name)!;
    return read.result.parse(run(read.query.parse(query), { ...context, now: Date.now(), epoch: "" }));
  };
  return { run, read };
}
