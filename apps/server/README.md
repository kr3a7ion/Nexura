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
| `pnpm check:imports` | A department uses only another department's `public.ts`, and only `kernel/db.ts` opens the database |

## Where things are

| Folder | Holds |
|---|---|
| `src/main.ts`, `config.ts`, `server.ts` | Starting, settings, stopping |
| `src/http` | Requests, answers and errors |
| `src/kernel` | Database, transactions, migrations, log |
| `packages/contract` | What the server and the screens share: money, error and health shapes, the product's name |

Node runs the TypeScript files as they are, so there is no build step.
