import type { Request, RequestHandler } from "express";
import { refusal } from "../runner/refusal.ts";

const isThisComputer = (address = "") => /^(::ffff:)?127\.|^::1$/.test(address);

/** Encrypted, or never leaves this computer. A proxy's word for it is not taken. */
const isPrivate = ({ secure, socket }: Request) => secure || isThisComputer(socket.remoteAddress);

/**
 * Stops requests over a readable network, and changes asked for by another website's page.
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
    next();
  };
}
