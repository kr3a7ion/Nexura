import crypto from "node:crypto";
import type { RequestHandler } from "express";

declare global {
  namespace Express {
    interface Request {
      requestId: string;
    }
  }
}

/** Gives each request an id: in the answer, in its log line, and in any error the user sees. */
export const requestId: RequestHandler = (req, res, next) => {
  // Keep the caller's id, so a chain of calls has one. It goes into the log, so only safe ones.
  const given = req.get("x-request-id") ?? "";
  req.requestId = /^[\w-]{1,64}$/.test(given) ? given : crypto.randomUUID();
  res.set("x-request-id", req.requestId);
  next();
};
