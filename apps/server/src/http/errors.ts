import type { ErrorResponse } from "@hms/contract/errors";
import type { ErrorRequestHandler, RequestHandler } from "express";
import type { Logger } from "pino";
import { AppError } from "../kernel/appError.ts";

/** Express marks an address it cannot decode this way. No other error's status is trusted: it may be about something else. */
const isBadAddress = (err: unknown) => err instanceof URIError && "status" in err && err.status === 400;

export const notFound: RequestHandler = () => {
  throw new AppError(404, "NOT_FOUND", "There is nothing at this address.");
};

export function errorHandler(log: Logger): ErrorRequestHandler {
  return (err, req, res, next) => {
    let refusal: AppError;
    if (err instanceof AppError) refusal = err;
    else if (isBadAddress(err)) refusal = new AppError(400, "INVALID_REQUEST", "This address could not be read.");
    else {
      log.error({ err, requestId: req.requestId }, "request failed");
      refusal = new AppError(500, "INTERNAL_ERROR", "Something went wrong on the server. Please try again.");
    }
    if (res.headersSent) return next(err);
    const { status, code, message, extra } = refusal;
    const body: ErrorResponse = { error: { code, message, ...extra, requestId: req.requestId } };
    res.status(status).json(body);
  };
}
