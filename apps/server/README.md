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

A new server has no account and no password. The first `setup.createOwner` makes the owner, once.
There is no HTTPS yet (Part 4a), so the server answers only this computer; any other gets
"HTTPS_REQUIRED". Everything that changes something must carry an `Origin` header with one of the
server's own addresses, as browsers do by themselves.

While you develop, the records are in `apps/server/data`. Delete that folder to start again
from nothing. Its file `hotel.key` belongs to the database beside it: without it, ID numbers and door
codes can't be read, and the server does not start. Door locks are pretend ones until Part 18.

## Settings

| Setting | Meaning | If left out |
|---|---|---|
| `HMS_DATA_DIR` | Folder for the database, logs and copies made before an upgrade | The server does not start |
| `HMS_HOST` | Address to listen on | `127.0.0.1`: this computer only |
| `HMS_PORT` | Port | `4100` |
| `HMS_ADDRESSES` | The addresses staff open, such as `https://hotel.example:4100`, separated by commas. A development server for the screens needs its own here | This computer's own |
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
| `src/runner` | What every command and read goes through: access, sending twice, the audit log, the epoch |
| `src/jobs` | Work done after a command: the queue, the worker, tidying |
| `src/adapters` | What talks to other systems. Now only door locks, pretend ones |
| `src/modules` | One folder for each department, with its commands and reads |
| `src/modules/people` | Staff, sign-in, sessions, wrong tries, and what each person may open |
| `src/kernel/roomNights.ts`, `heldRooms.ts`, `roomCount.ts` | The only code that gives a room to a booking, a group or a waiting guest, and the only count of free rooms |
| `src/kernel/clock.ts` | What time it is, also when the computer's clock is wrong. Commands and jobs never read that clock; they use `now` from their context |
| `src/modules/property` | Room types, rooms, prices, tax and closed rooms |
| `src/modules/reservations` | Bookings, groups and the waiting list; `endHolds.ts` releases and passes on what is over |
| `src/modules/guests` | Guest profiles |
| `src/modules/signature` | The registration card: which device guests sign on at each desk, paired tablets, cards that wait for a signature, and the signatures. What is on the card is in `src/modules/frontOffice/card.ts`. |
| `src/modules/finance` | Bills of guests, groups and companies: charges, payments, receipts, invoices and company accounts. `entries.ts` is the only code that adds to a bill. `corrections.ts` and `refunds.ts` make one lower and give money back. `days.ts` says what stops a day from being closed, and adds up its journal. |
| `src/modules/approvals` | Requests that need a second person's yes. A command becomes one with `approvable(...)`, and is listed in `src/parts.ts`. |
| `src/parts.ts` | The list of all commands, reads, jobs and topics the server is made of |
| `packages/contract` | What the server and the screens share: commands, live events, errors, money, the product's name |

## Add a command

A read is added the same way, with `read(...)`, `reads.ts` and `answer(...)`.

1. Declare it in `packages/contract/<department>/`, and add it to `commands.ts` there.
   If it depends on today's date, give it `needsToday: true`: it waits while nobody knows the date.
2. Write its handler in `src/modules/<department>/commands/`, and add it to `src/parts.ts`.
   Tell the runner each record you change with `changed(...)`.
   Slow private work, such as hashing, goes in the first function of `handlePrepared(...)`.
3. Run `pnpm openapi`.

## The mark file

`last-saved.mark`, beside the database, lets the server notice that someone put back an older
copy. Never copy it with a backup. Without it, the server starts a new epoch, which is safe:
all screens load again.

Node runs the TypeScript files as they are, so there is no build step.
