// Kept apart from testServer.ts, because a program that a test starts cannot load vitest.
import { command } from "@hms/contract/command";
import { secret } from "@hms/contract/secret";
import { z } from "zod";
import { shipped, type Parts } from "../src/parts.ts";
import type { Access, Identity } from "../src/runner/access.ts";
import { handle } from "../src/runner/handler.ts";

export const manager: Identity = { personId: "p-1", deviceId: "d-1", screens: new Set(["properties-settings", "test"]) };
export const cleaner: Identity = { personId: "p-2", deviceId: "d-2", screens: new Set(["room-board"]) };

/** Trusts a header, which only tests may do. It lives here so that the program cannot contain it. */
export const testAccess: Access = {
  identify: (req) => ({ manager, cleaner })[String(req.headers["x-test-person"])] ?? null,
};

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

/** The shipped hotel, with a person signed in and three commands that no real part has. */
export const testParts: Parts = {
  ...shipped,
  access: testAccess,
  declared: [...shipped.declared, giveCode, failAfterWriting, waitForNetwork],
  // Always fails, so that what was queued can still be looked at.
  jobs: { ...shipped.jobs, "test.job": { run: async () => { throw new Error("not now"); } } },
  handlers: [
    ...shipped.handlers,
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
