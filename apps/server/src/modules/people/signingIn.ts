// What the commands for signing in share.
import type { Secret } from "@hms/contract/secret";
import type { AppError } from "../../kernel/appError.ts";
import type { Db } from "../../kernel/db.ts";
import type { Identity } from "../../runner/access.ts";
import { weakness } from "./passwords.ts";
import type { Prove } from "./tries.ts";

interface User {
  personId: string;
  username: string;
  passwordHash: string;
  mustChange: 0 | 1;
  firstSignedInAt: number | null;
  leftOn: string | null;
  /** Only the owner has one. */
  codeHash: string | null;
}

const USER = `
  SELECT u.person_id AS personId, u.username, u.password_hash AS passwordHash, u.must_change AS mustChange,
         u.first_signed_in_at AS firstSignedInAt, p.left_on AS leftOn, c.code_hash AS codeHash
  FROM users u JOIN staff p ON p.id = u.person_id LEFT JOIN owner_reset_codes c ON c.person_id = u.person_id`;

export const userNamed = (db: Db, username: string) => db.prepare(`${USER} WHERE u.username = ?`).get(username) as User | undefined;
export const userOf = (db: Db, personId: string) => db.prepare(`${USER} WHERE u.person_id = ?`).get(personId) as User;

export const WRONG_CURRENT = "Your current password is wrong.";

/** Asks people who are signed in for their password once more. Returns its hash. */
export async function proveOwn(prove: Prove, caller: Parameters<Prove>[0] & { person: Identity }, password: Secret): Promise<string> {
  const { username, personId, passwordHash } = userOf(caller.db, caller.person.personId);
  await prove(caller, { username, personId, hashed: passwordHash, secret: password, wrong: WRONG_CURRENT });
  return passwordHash;
}

export function mustBeStrong(password: Secret, username: string, refuse: (code: "WEAK_PASSWORD", message: string) => AppError): void {
  const why = weakness(password, username);
  if (why) throw refuse("WEAK_PASSWORD", why);
}
