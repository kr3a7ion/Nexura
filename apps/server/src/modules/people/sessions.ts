import crypto from "node:crypto";
import { Secret } from "@hms/contract/secret";
import type { Db } from "../../kernel/db.ts";
import type { Context } from "../../runner/handler.ts";

export const SESSION_COOKIE = "hms_session";
export const DEVICE_COOKIE = "hms_device";
/** Longer than any shift. The next day, everyone signs in again. */
const SESSION_MS = 16 * 60 * 60_000;
/** The longest that browsers keep a cookie. After that, IT registers the device again. */
export const DEVICE_MS = 400 * 24 * 60 * 60_000;

export const newToken = () => new Secret(crypto.randomBytes(32).toString("base64url"));
/** A token is too long to guess, so a fast hash is enough. */
export const hashToken = (token: string) => crypto.createHash("sha256").update(token).digest("hex");

type Starting = Pick<Context, "db" | "now" | "deviceId" | "actAs" | "setCookie">;

export function startSession({ db, now, deviceId, actAs, setCookie }: Starting, personId: string): void {
  const token = newToken();
  db.prepare("INSERT INTO sessions (id, token_hash, person_id, device_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(crypto.randomUUIDv7(), hashToken(token.reveal()), personId, deviceId, now, now + SESSION_MS);
  actAs(personId);
  setCookie(SESSION_COOKIE, token, SESSION_MS);
}

/** After the clock was put back, nothing that began while it was wrong may last longer than it should. */
export function shortenTimes(db: Db, now: number): void {
  db.prepare("UPDATE sessions SET expires_at = ? WHERE expires_at > ?").run(now + SESSION_MS, now + SESSION_MS);
  db.prepare("DELETE FROM sign_in_failures WHERE last_at > ?").run(now);
}

/** Ties a session to the device it goes on with. */
export function moveSession(db: Db, sessionId: string, deviceId: string): void {
  db.prepare("UPDATE sessions SET device_id = ? WHERE id = ?").run(deviceId, sessionId);
}

export function endSessionsOn(db: Db, deviceId: string): void {
  db.prepare("DELETE FROM sessions WHERE device_id = ?").run(deviceId);
}

/** Signs out whoever is signed in on this browser. */
export function endSession({ db, sessionId, setCookie }: Pick<Context, "db" | "sessionId" | "setCookie">): void {
  if (sessionId === null) return;
  db.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
  setCookie(SESSION_COOKIE, null);
}

/** Ends a person's sessions, all or all but one. Their live streams end when the command is saved. */
export function endSessions(db: Db, personId: string, except = ""): void {
  db.prepare("DELETE FROM sessions WHERE person_id = ? AND id <> ?").run(personId, except);
}
