import { z } from "zod";
import type { Callers } from "./command.ts";

/** Something a screen can read. The server, the screens and the API document are all made from this. */
export interface Read<Query extends z.ZodType = z.ZodType, Result extends z.ZodType = z.ZodType> {
  /** <department>.<list>, answered at GET /v1/<department>/<list>. */
  name: `${string}.${string}`;
  screens: Callers;
  /** What may follow the "?" in the address. */
  query: Query;
  result: Result;
}

export const read = <Query extends z.ZodObject, Result extends z.ZodObject>(declared: Read<Query, Result>): Read<Query, Result> =>
  declared;

export const pathOf = ({ name }: Read) => `/v1/${name.replace(".", "/")}`;

/** For a read that takes nothing. */
export const NOTHING = z.object({});

/** For a list: how many to send, and where the last page ended. */
export const PAGE = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  after: z.string().max(100).default(""),
});

export const pageOf = <Item extends z.ZodType>(item: Item) =>
  z.object({ items: z.array(item), /** Send it as "after" for the next page. Null on the last page. */ next: z.string().nullable() });
