import { EPOCH_HEADER, KEY_HEADER } from "@hms/contract/command";
import type { Router } from "express";
import type { Access } from "../runner/access.ts";
import type { Handler } from "../runner/handler.ts";
import { runCommand, type RunnerOptions } from "../runner/run.ts";

/** One route for each command. */
export function addCommandRoutes(api: Router, handlers: readonly Handler[], access: Access, runner: RunnerOptions): void {
  for (const handler of handlers) {
    api.post(`/v1/commands/${handler.command.name}`, (req, res) => {
      const answer = runCommand(runner, handler, {
        person: access.identify(req),
        input: req.body,
        key: req.get(KEY_HEADER) ?? "",
        epoch: req.get(EPOCH_HEADER) ?? "",
        requestId: req.requestId,
      });
      res.json(answer);
    });
  }
}
