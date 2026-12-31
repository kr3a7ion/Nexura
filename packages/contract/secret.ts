import { z } from "zod";

/**
 * A password, code or link that must not be kept. Saving, logging or printing it gives
 * "[secret]", so it cannot reach a saved answer, the audit log, a job or central by mistake.
 * Only reveal() gives the text.
 */
export class Secret {
  readonly #text: string;

  constructor(text: string) {
    this.#text = text;
  }

  reveal(): string {
    return this.#text;
  }

  toJSON(): string {
    return "[secret]";
  }

  toString(): string {
    return "[secret]";
  }
}

/** Marks a field of a command as secret. It is sent as plain text, and is a Secret once checked. */
export const secret = (text: z.ZodString) => text.transform((value) => new Secret(value));

/** A copy with every secret in plain text. Only for the one answer to the person who asked. */
export function reveal(value: unknown): unknown {
  if (value instanceof Secret) return value.reveal();
  if (Array.isArray(value)) return value.map(reveal);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, reveal(item)]));
}
