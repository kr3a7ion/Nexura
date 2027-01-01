// Kept apart from testServer.ts, because a program that a test starts cannot load vitest.
import { command } from "@hms/contract/command";
import { secret } from "@hms/contract/secret";
import { z } from "zod";
import { createPretendLock } from "../src/adapters/locks/pretendLock.ts";
import { createPasswords } from "../src/modules/people/passwords.ts";
import { createParts, type Parts } from "../src/parts.ts";
import type { Clock } from "../src/kernel/clock.ts";
import type { Access, Identity } from "../src/runner/access.ts";
import { handle } from "../src/runner/handler.ts";

const person = (personId: string, screens: string[]): Identity => ({
  personId, sessionId: "s", deviceId: null, role: "MGT", level: "Manager", department: "Management",
  mustChange: false, departments: [], screens: new Set(screens),
});
export const manager = person("p-1", ["hotel-config", "test"]);
export const cleaner = person("p-2", ["hk-board"]);

/** Trusts a header, which only tests may do. It lives here so that the program cannot contain it. */
export const testAccess: Access = {
  identify: (req) => ({ manager, cleaner })[String(req.headers["x-test-person"])] ?? null,
  deviceOf: () => null,
  tabletOf: () => null,
};

export const quickPasswords = () => createPasswords({ memoryCost: 8, timeCost: 1, parallelism: 1 });
/** How long the server wanted wrong tries to wait. Tests do not wait. */
export const waits: number[] = [];
/** The doors of every test hotel. A test may put its own answer in the place of theirs. */
export const doors = createPretendLock();
/** Believes the computer, so that a test may set the date. The real clock has tests of its own. */
export const sureClock: Clock = {
  read: () => ({ now: Date.now(), pcTime: Date.now(), isSure: true, isDaySure: true }), now: () => Date.now(), takeJumps: () => [], confirm() {},
};
/** The real server, except that a password takes no time. Section 9.1's strength has a test of its own. */
export const quickParts: Parts = { ...createParts(quickPasswords(), async (ms) => { waits.push(ms); }, doors), clock: () => sureClock };

const giveCode = command({
  name: "test.giveCode",
  screens: ["test"],
  input: z.strictObject({ password: secret(z.string()), note: z.string() }),
  result: z.object({ note: z.string(), code: secret(z.string()) }),
  refusals: {},
});

const failAfterWriting = command({
  name: "test.failAfterWriting",
  screens: ["test"],
  input: z.strictObject({ refuse: z.boolean() }),
  result: z.object({}),
  refusals: { TOO_LATE: 422 },
});

const waitForNetwork = command({
  name: "test.waitForNetwork",
  screens: ["test"],
  input: z.strictObject({ unknownJob: z.boolean() }),
  result: z.object({ waited: z.boolean() }),
  refusals: {},
});

/** The real server, with a person signed in and three commands that no real part has. */
export const testParts: Parts = {
  ...quickParts,
  access: () => testAccess,
  declared: [...quickParts.declared, giveCode, failAfterWriting, waitForNetwork],
  // Always fails, so that what was queued can still be looked at.
  jobs: { ...quickParts.jobs, "test.job": { run: async () => { throw new Error("not now"); } } },
  handlers: [
    ...quickParts.handlers,
    handle(giveCode, (input, ctx) => {
      // Careless on purpose: it hands the secrets to every place that keeps something.
      const everything = { ...input, code: secret(z.string()).parse("tell-nobody-2") };
      ctx.changed({ topic: "hotel", record: "test", id: "t", version: 1, before: null, after: everything, central: everything });
      ctx.addJob("test.job", everything);
      return { note: input.note, code: everything.code };
    }),
    handle(failAfterWriting, ({ refuse }, ctx) => {
      ctx.db.prepare("UPDATE hotel SET name = 'half done'").run();
      ctx.changed({ topic: "hotel", record: "test", id: "t", version: 1, before: null, after: {}, central: {} });
      ctx.addJob("test.job", {});
      if (refuse) throw ctx.refuse("TOO_LATE", "The guest has left.");
      throw new Error("broken");
    }),
    // Two mistakes a handler can make.
    handle(waitForNetwork, ({ unknownJob }, ctx) => {
      ctx.db.prepare("UPDATE hotel SET name = 'half done'").run();
      if (unknownJob) ctx.addJob("no.such.job", {});
      return Object.assign(Promise.resolve(), { waited: true });
    }),
  ],
};
