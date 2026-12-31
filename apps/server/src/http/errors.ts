import type { ErrorResponse } from "@hms/contract/errors";
import type { ErrorRequestHandler, RequestHandler } from "express";
import type { Logger } from "pino";

type Status = 400 | 401 | 403 | 404 | 409 | 413 | 422 | 429 | 500 | 503;
type Extra = Pick<ErrorResponse["error"], "field" | "details">;

/** A refusal the caller should see. Throw it anywhere; inside a transaction it also undoes the writes. */
export class AppError extends Error {
  readonly status: Status;
  readonly code: string;
  readonly extra: Extra;

  constructor(status: Status, code: string, message: string, extra: Extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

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
