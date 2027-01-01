import crypto from "node:crypto";
import { Secret } from "@hms/contract/secret";
import { hash, verify, type Options } from "@node-rs/argon2";
import { refusal } from "../../runner/refusal.ts";

/** OWASP's advice for Argon2id, the kind this library uses unless told otherwise. */
const STRENGTH: Options = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };
/** Each one takes 19 MB while it runs. More people than this do not sign in at one moment. */
export const MOST_AT_ONCE = 30;

/** Without letters and digits that look alike. */
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const randomText = (length: number) =>
  Array.from({ length }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join("");

export const temporaryPassword = () => new Secret(randomText(10));
/** Like 7K2M-QX9P-4RTB. */
export const newPaperCode = () => new Secret(randomText(12).toUpperCase().match(/.{4}/g)!.join("-"));
/** The code as it is hashed. People leave out the dashes, or type small letters. */
export const plainCode = (code: Secret) => new Secret(code.reveal().replace(/[^a-z0-9]/gi, "").toUpperCase());

/** The first ones anybody tries, of those that are long enough and have a number. */
const COMMON = new Set(
  ("12345678 123456789 1234567890 0123456789 87654321 987654321 11111111 00000000 88888888 12341234 11223344 " +
    "password1 password12 password123 password1234 passw0rd p@ssw0rd p@ssword1 pa55word 1q2w3e4r 1qaz2wsx q1w2e3r4 " +
    "1q2w3e4r5t qwerty12 qwerty123 qwerty1234 qwertyuiop1 qwer1234 asdf1234 abcd1234 abc12345 a1234567 a12345678 " +
    "iloveyou1 iloveyou2 welcome1 welcome123 welcome2026 admin123 admin1234 administrator1 letmein1 letmein123 " +
    "football1 sunshine1 princess1 superman1 monkey123 dragon123 master123 changeme1 changeme123 secret123 test1234 " +
    "jesus123 jesus1234 blessed1 blessed123 godisgood1 nigeria1 nigeria123 naija123 lagos123 abuja123 chelsea1 " +
    "arsenal1 hotel123 hotel1234 reception1 frontdesk1 manager1 manager123").split(" "),
);

/** Why this password will not do, or null. Its length and number are checked before. */
export function weakness(password: Secret, username: string): string | null {
  const text = password.reveal().toLowerCase();
  if (COMMON.has(text)) return "That password is one of the first people guess. Choose another.";
  if (username.length >= 4 && text.includes(username)) return "Leave your username out of your password.";
  return null;
}

/** Making and checking hashes is refused with BUSY while too many are under way. */
export interface Passwords {
  /** True when the next one would be refused. */
  isBusy(): boolean;
  hash(text: Secret): Promise<string>;
  /** Without a hash it works just as long and says no, so the time does not tell who exists. */
  matches(hashed: string | null, text: Secret): Promise<boolean>;
}

/** Only tests give another strength. No setting can. */
export function createPasswords(strength: Options = STRENGTH): Passwords {
  let working = 0;
  async function counted<T>(work: () => Promise<T>): Promise<T> {
    if (working >= MOST_AT_ONCE) throw refusal("BUSY", "The server is busy. Try again in a moment.");
    working++;
    try {
      return await work();
    } finally {
      working--;
    }
  }
  const nobodys = hash(crypto.randomBytes(16), strength);

  return {
    isBusy: () => working >= MOST_AT_ONCE,
    hash: (text) => counted(() => hash(text.reveal(), strength)),
    async matches(hashed, text) {
      const right = await counted(async () => verify(hashed ?? await nobodys, text.reveal()));
      return right && hashed !== null;
    },
  };
}
