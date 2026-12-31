import type { HealthResponse } from "@hms/contract/health";
import type { RequestHandler } from "express";
import type { Db } from "../kernel/db.ts";

/** Needs no sign-in: the installer and the desks ask before anyone has signed in. */
export function health(db: Db, version: string): RequestHandler {
  const readVersion = db.prepare("SELECT coalesce(max(version), 0) FROM schema_migrations").pluck();
  return (_req, res) => {
    let schemaVersion: number | null = null;
    try {
      schemaVersion = readVersion.get() as number;
    } catch {
      // The answer below says no.
    }
    const ok = schemaVersion !== null;
    const body: HealthResponse = { ok, version, schemaVersion };
    res.status(ok ? 200 : 503).json(body);
  };
}
