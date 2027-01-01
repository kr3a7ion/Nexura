import * as contract from "@hms/contract/security/keys";
import { unseal } from "../../../kernel/hotelKey.ts";
import { handle } from "../../../runner/handler.ts";
import { findKey } from "../keys.ts";

const showCode = handle(contract.showCode, ({ keyId }, { db, changed, refuse }) => {
  const key = findKey(db, keyId);
  if (key?.kind !== "code") throw refuse("NO_SUCH_KEY", "There is no such door code.");
  if (key.endedAt !== null) throw refuse("KEY_ENDED", "That door code no longer works.");
  changed({ topic: "keys", record: "doorKey", id: keyId, version: key.version, before: null, after: { hasSeen: "code" } });
  return { code: unseal(db, key.sealedCode!) };
});

export const keyHandlers = [showCode];
