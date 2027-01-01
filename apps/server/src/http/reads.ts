import { pathOf } from "@hms/contract/read";
import type { Router } from "express";
import type { Clock } from "../kernel/clock.ts";
import type { Db } from "../kernel/db.ts";
import { admit, type Access } from "../runner/access.ts";
import type { Reader } from "../runner/reader.ts";
import { checkInput } from "../runner/run.ts";

/** One route for each thing a screen can read. */
export function addReadRoutes(api: Router, readers: readonly Reader[], access: Access, { db, clock, epoch }: { db: Db; clock: Clock; epoch: string }): void {
  for (const { read, run } of readers) {
    api.get(pathOf(read), (req, res) => {
      const person = admit(() => access.identify(req), read.screens);
      res.json(run(checkInput(read.query, req.query), {
        db,
        now: clock.now(),
        clock,
        epoch,
        get person() {
          if (!person) throw new Error(`${read.name} is public, so it has no person.`);
          return person;
        },
      }));
    });
  }
}
