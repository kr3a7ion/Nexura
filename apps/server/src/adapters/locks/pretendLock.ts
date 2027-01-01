// Doors that exist only in memory, until the real locks come (Part 18). They do what a real lock must do.
import type { KeyForDoor, Lock } from "./lock.ts";

export interface PretendLock extends Lock {
  /** Does this code open this door at this moment? */
  opens(roomId: string, code: string, at: number): boolean;
}

export function createPretendLock(): PretendLock {
  const keys = new Map<string, KeyForDoor>();
  return {
    async put(key) { keys.set(key.keyId, key); },
    async take({ keyId }) { keys.delete(keyId); },
    opens: (roomId, code, at) => [...keys.values()].some((key) => key.roomId === roomId && key.code?.reveal() === code && key.until > at),
  };
}
