import type { ErrorResponse } from "@hms/contract/errors";

type Status = 400 | 401 | 403 | 404 | 409 | 413 | 422 | 429 | 500 | 503;
export type Extra = Pick<ErrorResponse["error"], "field" | "details">;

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
