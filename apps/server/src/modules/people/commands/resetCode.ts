import * as contract from "@hms/contract/people/signIn";
import { handlePrepared, type Handler } from "../../../runner/handler.ts";
import { newResetCode, plainCode, type Passwords } from "../passwords.ts";
import { changePerson, rememberGiver, saveResetCode, setPassword } from "../people.ts";
import { endSessions } from "../sessions.ts";
import { mustBeStrong, proveOwn, userNamed, userOf, WRONG_CURRENT } from "../signingIn.ts";
import type { Prove } from "../tries.ts";

const WRONG = "Wrong username or reset code.";

export function resetCodeHandlers(passwords: Passwords, prove: Prove): Handler[] {
  async function makeCode() {
    const newCode = newResetCode();
    return { newCode, codeHash: await passwords.hash(plainCode(newCode)) };
  }

  const useResetCode = handlePrepared(
    contract.useResetCode,
    async ({ username, code, password }, caller) => {
      const user = userNamed(caller.db, username);
      const proved = user && !user.leftOn ? user.codeHash : null;
      await prove(caller, { username, personId: user?.personId ?? null, hashed: proved, secret: plainCode(code), wrong: WRONG });
      mustBeStrong(password, username, caller.refuse);
      return { proved, hash: await passwords.hash(password), ...(await makeCode()) };
    },
    ({ username }, context, { proved, hash, newCode, codeHash }) => {
      const { db, now, refuse, actAs } = context;
      const user = userNamed(db, username);
      if (!user || user.leftOn || user.codeHash !== proved) throw refuse("WRONG_PASSWORD", WRONG);
      const { personId } = user;
      changePerson(context, personId, () => setPassword(db, personId, hash, false));
      rememberGiver(db, personId, null, now);
      saveResetCode(db, personId, codeHash, now);
      endSessions(db, personId);
      actAs(personId);
      return { newCode };
    },
  );

  const makeResetCode = handlePrepared(
    contract.makeResetCode,
    async ({ password }, caller) => ({ proved: await proveOwn(prove, caller, password), ...(await makeCode()) }),
    (_input, { db, now, person: { personId }, refuse }, { proved, newCode, codeHash }) => {
      const user = userOf(db, personId);
      if (user.passwordHash !== proved) throw refuse("WRONG_PASSWORD", WRONG_CURRENT);
      if (!user.codeHash) throw refuse("NOT_OWNER", "Only the owner has a reset code.");
      saveResetCode(db, personId, codeHash, now);
      return { newCode };
    },
  );

  return [useResetCode, makeResetCode];
}
