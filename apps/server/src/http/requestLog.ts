import type { RequestHandler } from "express";
import type { Logger } from "pino";

/**
 * One line for each request. It names the route, such as /g/:token, and not the address,
 * because an address can hold a guest's private link. Bodies and headers are left out too.
 */
export function requestLog(log: Logger): RequestHandler {
  return (req, res, next) => {
    const startedAt = performance.now();
    const { method, requestId } = req;
    res.on("close", () => {
      const route: string = req.route?.path ?? "none";
      const fields = { requestId, method, route, status: res.statusCode, ms: Math.round(performance.now() - startedAt) };
      if (!res.writableFinished) log.warn(fields, "caller left before the answer");
      else if (res.statusCode >= 500) log.error(fields, "request");
      else log.info(fields, "request");
    });
    next();
  };
}
