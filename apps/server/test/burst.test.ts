import assert from "node:assert/strict";
import { setTimeout } from "node:timers/promises";
import { test, vi } from "vitest";
import { MOST_AT_ONCE } from "../src/modules/people/passwords.ts";
import { openHotel } from "./hotel.ts";

const seen = vi.hoisted(() => ({ delayMs: 0, running: 0, most: 0 }));

// The real library, watched, and slow enough for a burst to meet itself.
vi.mock("@node-rs/argon2", async (load) => {
  const real = await load<typeof import("@node-rs/argon2")>();
  return {
    ...real,
    async hash(...args: Parameters<typeof real.hash>) {
      seen.most = Math.max(seen.most, ++seen.running);
      await setTimeout(seen.delayMs);
      return real.hash(...args).finally(() => { seen.running--; });
    },
  };
});

test("a burst of new accounts and new passwords never hashes more than the limit at once", async () => {
  const { owner, hire } = await openHotel();
  const { personId } = await hire("HK");
  seen.delayMs = 1000;
  const answers = await Promise.all(Array.from({ length: 50 }, (_, i) => i % 2
    ? owner.send("people.createUser", { name: `Person ${i}`, username: `new${i}`, role: "HK" })
    : owner.send("people.resetPassword", { personId })));

  assert.equal(seen.most, MOST_AT_ONCE);
  const refused = answers.filter(({ status }) => status !== 200);
  assert.equal(refused.length, 50 - MOST_AT_ONCE);
  assert.deepEqual(new Set(refused.map(({ status, body }) => `${status} ${body.error.code}`)), new Set(["429 BUSY"]));
  assert.equal((await owner.send("people.resetPassword", { personId })).status, 200, "afterwards there is room again");
});
