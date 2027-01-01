// What the server asks of any door lock system.
import type { Secret } from "@hms/contract/secret";

export interface KeyForDoor {
  keyId: string;
  roomId: string;
  /** Null for a card. */
  code: Secret | null;
  /** The lock itself must end the key then, because it may be out of reach at that moment. */
  until: number;
}

/**
 * Both may be called again for the same key, also when it was done before and the answer was lost, and must then do no
 * harm. An error must not hold the code, because it goes to the log.
 */
export interface Lock {
  /** Makes a key work, or changes until when it does. */
  put(key: KeyForDoor): Promise<void>;
  /** Ends a key. One that the lock does not know is ended already. */
  take(key: Pick<KeyForDoor, "keyId" | "roomId">): Promise<void>;
}

/** The lock system can't be reached now. Any other error means that it refused. */
export class LockOffline extends Error {}
