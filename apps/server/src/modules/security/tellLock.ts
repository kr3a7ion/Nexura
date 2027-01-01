import { LockOffline, type Lock } from "../../adapters/locks/lock.ts";
import type { JobHandler } from "../../jobs/worker.ts";
import { unseal } from "../../kernel/hotelKey.ts";
import { changeKey, findKey } from "./keys.ts";

/** A lock that says nothing for this long is out of reach. Otherwise one of them would hold up the keys of every room. */
const LONGEST_ANSWER_MS = 10_000;

async function within(answer: Promise<void>, ms: number): Promise<void> {
  const silence = Promise.withResolvers<void>();
  const timer = setTimeout(() => silence.reject(new LockOffline("The lock did not answer.")), ms);
  await Promise.race([answer, silence.promise]).finally(() => clearTimeout(timer));
}

/**
 * Tells the lock how a key is now: until when it works, or that it has ended. It looks at the key itself and not at what
 * was asked, so a try that comes late can't bring an ended key back. Until the lock confirms, it is tried again.
 */
export const tellLock = (lock: Lock, longestAnswerMs = LONGEST_ANSWER_MS): JobHandler => ({
  async run(data, { db, save }) {
    const { keyId } = data as { keyId: string };
    const key = findKey(db, keyId)!;
    if (key.lockState === "done") return;
    const { roomId, validUntil, endedAt, sealedCode } = key;
    const ask = endedAt === null ? lock.put({ keyId, roomId, code: sealedCode && unseal(db, sealedCode), until: validUntil }) : lock.take({ keyId, roomId });
    const problem = await within(ask, longestAnswerMs).then(() => null, (err: unknown) => ({ err }));
    save((changed) => {
      const now = findKey(db, keyId)!;
      // It was changed while the lock answered. That change has a job of its own.
      if (now.validUntil !== validUntil || now.endedAt !== endedAt) return;
      const lockState = !problem ? "done" : problem.err instanceof LockOffline ? "offline" : "failed";
      if (now.lockState !== lockState) changeKey({ db, changed }, now, { lockState });
      if (lockState === "done" && endedAt !== null) db.prepare("UPDATE door_keys SET sealed_code = NULL WHERE id = ?").run(keyId);
    });
    if (problem) throw problem.err;
  },
});
