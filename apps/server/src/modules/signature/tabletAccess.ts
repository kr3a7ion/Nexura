import { readCookie } from "../../http/cookies.ts";
import type { Db } from "../../kernel/db.ts";
import type { Access, TabletIdentity } from "../../runner/access.ts";
import { hashToken } from "../people/public.ts";

export const TABLET_COOKIE = "hms_tablet";

/** Finds which paired tablet sent a request. One that was unpaired is nobody. */
export function createTabletAccess(db: Db): Access["tabletOf"] {
  const find = db.prepare("SELECT id AS tabletId, desk_id AS deskId FROM sign_tablets WHERE token_hash = ? AND ended_at IS NULL");
  return (request) => {
    const token = readCookie(request, TABLET_COOKIE);
    return token ? (find.get(hashToken(token)) as TabletIdentity | undefined) ?? null : null;
  };
}
