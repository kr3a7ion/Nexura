# Hotel server

This program runs on one computer in the hotel and keeps the hotel's records. It needs no
internet. It replaces `apps/local-server`, part by part, as set out in
[the blueprint](../../docs/server/BLUEPRINT.md), section 12.

## Run it

You need Node.js 26 and pnpm 10. From the top folder of the repository:

```
pnpm install
pnpm --filter @hms/server dev
```

There is no sign-in yet (Part 3), so the server answers every command with "Sign in first".

Then open <http://127.0.0.1:4100/v1/health>. `"ok": true` means that the server works. It
starts again by itself when you change a file. Stop it with Ctrl+C.

While you develop, the records are in `apps/server/data`. Delete that folder to start again
from nothing.

## Settings

| Setting | Meaning | If left out |
|---|---|---|
| `HMS_DATA_DIR` | Folder for the database, logs and copies made before an upgrade | The server does not start |
| `HMS_HOST` | Address to listen on | `127.0.0.1`: this computer only |
| `HMS_PORT` | Port | `4100` |
| `HMS_LOG_LEVEL` | `debug`, `info`, `warn` or `error` | `info` |

`dev.env` holds the ones used by `dev`.

## Test it

From the top folder:

| Command | What it checks |
|---|---|
| `pnpm typecheck` | Types |
| `pnpm test` | Everything, on real database files. It also kills the server while it writes. |
| `pnpm check:names` | The product's name is only in `packages/contract/brand/brand.json` |
| `pnpm check:openapi` | `docs/server/openapi.json` is up to date. `pnpm openapi` writes it again. |
| `pnpm check:imports` | A department uses only another department's `public.ts`, and only `kernel/db.ts` opens the database |

## Where things are

| Folder | Holds |
|---|---|
| `src/main.ts`, `config.ts`, `server.ts` | Starting, settings, stopping |
| `src/http` | Requests, answers and errors |
| `src/kernel` | Database, transactions, migrations, log |
| `src/migrations` | The tables, as numbered SQL files. An applied file never changes. |
| `src/runner` | What every command goes through: access, sending twice, the audit log, the epoch |
| `src/jobs` | Work done after a command: the queue, the worker, tidying |
| `src/modules` | One folder for each department, with its commands |
| `src/parts.ts` | The list of all commands, jobs and topics the server is made of |
| `packages/contract` | What the server and the screens share: commands, live events, errors, money, the product's name |

## Add a command

1. Declare it in `packages/contract/<department>/`, and add it to `commands.ts` there.
2. Write its handler in `src/modules/<department>/commands/`, and add it to `src/parts.ts`.
   Tell the runner each record you change with `changed(...)`.
3. Run `pnpm openapi`.

## The mark file

`last-saved.mark`, beside the database, lets the server notice that someone put back an older
copy. Never copy it with a backup. Without it, the server starts a new epoch, which is safe:
all screens load again.

Node runs the TypeScript files as they are, so there is no build step.
