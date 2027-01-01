import type { Request, RequestHandler } from "express";
import { isThisComputer } from "../runner/access.ts";
import { refusal } from "../runner/refusal.ts";

/** Encrypted, or never leaves this computer. A proxy's word for it is not taken. */
const isPrivate = ({ secure, socket }: Request) => secure || isThisComputer(socket);

/**
 * Stops requests over a readable network, and whatever another website's page asks for.
 * `origins` are the server's own addresses. Every browser names the page's address in the
 * Origin header when it changes something, and a page cannot alter it.
 */
export function guard(origins: ReadonlySet<string>): RequestHandler {
  return (req, _res, next) => {
    if (!isPrivate(req)) {
      throw refusal("HTTPS_REQUIRED", "This connection is not private, so nobody can sign in over it.");
    }
    if (req.method !== "GET" && req.method !== "HEAD" && !origins.has(req.get("origin") ?? "")) {
      throw refusal("WRONG_ORIGIN", "This request did not come from the hotel's own pages.");
    }
    // A read has no such header. But browsers say when another website asks, and by which name they found this server: a
    // website can give its own name this computer's address.
    const isOwnHost = [...origins].some((origin) => new URL(origin).host === req.get("host"));
    if (!isOwnHost || ["cross-site", "same-site"].includes(req.get("sec-fetch-site") ?? "")) {
      throw refusal("WRONG_ORIGIN", "This request did not come from the hotel's own pages.");
    }
    next();
  };
}
