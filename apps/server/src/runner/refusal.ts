import { COMMON_REFUSALS } from "@hms/contract/command";
import { AppError, type Extra } from "../kernel/appError.ts";

/** One of the refusals any command may give. */
export const refusal = (code: keyof typeof COMMON_REFUSALS, message: string, extra?: Extra) =>
  new AppError(COMMON_REFUSALS[code], code, message, extra);
