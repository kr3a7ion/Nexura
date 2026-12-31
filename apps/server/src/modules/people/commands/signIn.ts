import * as contract from "@hms/contract/people/signIn";
import { handle, handlePrepared, type Handler } from "../../../runner/handler.ts";
import type { Passwords } from "../passwords.ts";
import { changePerson, setPassword } from "../people.ts";
import { endSessions, SESSION_COOKIE, startSession } from "../sessions.ts";
import { mustBeStrong, proveOwn, userNamed, userOf, WRONG_CURRENT } from "../signingIn.ts";
import type { Prove } from "../tries.ts";

const WRONG = "Wrong username or password.";

export function signInHandlers(passwords: Passwords, prove: Prove): Handler[] {
  const signIn = handlePrepared(
    contract.signIn,
    async ({ username, password }, caller) => {
      const { personId = null, passwordHash = null } = userNamed(caller.db, username) ?? {};
      await prove(caller, { username, personId, hashed: passwordHash, secret: password, wrong: WRONG });
      return passwordHash;
    },
    ({ username }, context, proved) => {
      const { db, now, refuse } = context;
      const user = userNamed(db, username);
      // It was right a moment ago. It must still be the password.
      if (!user || user.passwordHash !== proved) throw refuse("WRONG_PASSWORD", WRONG);
      if (user.leftOn) throw refuse("ACCOUNT_CLOSED", "This account is closed.");
      if (user.firstSignedInAt === null) {
        changePerson(context, user.personId, () => {
          db.prepare("UPDATE users SET first_signed_in_at = ? WHERE person_id = ?").run(now, user.personId);
        });
      }
      startSession(context, user.personId);
      return { mustChange: user.mustChange === 1 };
    },
  );

  const signOut = handle(contract.signOut, (_input, { db, person, setCookie }) => {
    db.prepare("DELETE FROM sessions WHERE id = ?").run(person.sessionId);
    setCookie(SESSION_COOKIE, null);
    return {};
  });

  const changePassword = handlePrepared(
    contract.changePassword,
    async ({ current, next }, caller) => {
      const { db, person, refuse } = caller;
      const proved = await proveOwn(prove, caller, current);
      if (next.reveal() === current.reveal()) {
        const why = person.mustChange ? "Choose a password different from the temporary one." : "Choose a new password.";
        throw refuse("SAME_PASSWORD", why);
      }
      mustBeStrong(next, userOf(db, person.personId).username, refuse);
      return { proved, hash: await passwords.hash(next) };
    },
    (_input, context, { proved, hash }) => {
      const { db, person: { personId, sessionId }, refuse } = context;
      if (userOf(db, personId).passwordHash !== proved) throw refuse("WRONG_PASSWORD", WRONG_CURRENT);
      changePerson(context, personId, () => setPassword(db, personId, hash, false));
      endSessions(db, personId, sessionId);
      return {};
    },
  );

  return [signIn, signOut, changePassword];
}
