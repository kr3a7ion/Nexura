import type { IncomingMessage } from "node:http";
import type { CookieOptions, Request, Response } from "express";
import type { Cookie } from "../runner/run.ts";

export function readCookie({ headers }: IncomingMessage, name: string): string | null {
  const pairs = (headers.cookie ?? "").split(";").map((pair) => pair.trim());
  return pairs.find((pair) => pair.startsWith(`${name}=`))?.slice(name.length + 1) ?? null;
}

/** No script can read them, and no other website's page can send them. */
export function writeCookies(req: Request, res: Response, cookies: readonly Cookie[]): void {
  // Over plain HTTP, which the guard allows only on this computer, some browsers drop a secure cookie.
  const options: CookieOptions = { httpOnly: true, sameSite: "strict", path: "/", secure: req.secure };
  for (const { name, value, keepMs } of cookies) {
    if (value) res.cookie(name, value.reveal(), { ...options, ...(keepMs !== undefined && { maxAge: keepMs }) });
    else res.clearCookie(name, options);
  }
}
