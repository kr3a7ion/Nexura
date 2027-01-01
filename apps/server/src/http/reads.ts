import { pathOf } from "@hms/contract/read";
import type { Router } from "express";
import type { Clock } from "../kernel/clock.ts";
import type { Db } from "../kernel/db.ts";
import { admit, asker, type Access } from "../runner/access.ts";
import type { Reader } from "../runner/reader.ts";
import { checkInput } from "../runner/run.ts";

/** One route for each thing a screen can read. */
export function addReadRoutes(api: Router, readers: readonly Reader[], access: Access, { db, clock, epoch }: { db: Db; clock: Clock; epoch: string }): void {
  for (const { read, run } of readers) {
    api.get(pathOf(read), (req, res) => {
      const { person, tablet } = admit(asker(access, req), read.screens);
      res.json(run(checkInput(read.query, req.query), {
        db,
        now: clock.now(),
        clock,
        epoch,
        // Null for a read that does not ask for them.
        person: person!,
        tablet: tablet!,
      }));
    });
  }
}
