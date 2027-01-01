# Q-Hive hotel server: blueprint

Status: draft 3, agreed by architect and reviewer, 31 December 2026. Gideon settled the product name, Q-Hive, the same day.

This is a design. Gideon has seen it, and building has started with Part 1. The same day he decided that each desk may use a signing tablet or a signature pad (section 10.4).

The software is called **Q-Hive**. It was called HadaDesk for part of a day. The first name, Nexura, is used by another hospitality business; it appears below only as part of an existing repository or path. Each hotel keeps its own name on its papers and screens. "The product" means Q-Hive. Section 3.3 explains how the name is kept in one place.

**How to read the references**

- `LS/` means `apps/local-server/src/` in the Nexura repository, the old hotel server. `CS/` means `apps/central-server/src/`.
- `UI/` means `src/app/` in the Nexura-UI repository, read at commit `45d0420` (pull request 173, branch `claude/project-thread-87g0d4`). Line numbers are from that commit, not from `main`.
- **Tested** means the architect or the reviewer ran it in a scratch copy today. **Unverified** means it was reasoned or read, but not run or confirmed.
- Web sources were read on 31 December 2026; shop prices can be older copies and will change.

**Words used often**

- **Hotel server**: the program on one PC in the hotel. It holds the hotel's true records.
- **Central**: the cloud service the platform owner runs for all hotels.
- **Command**: one thing a person does, such as "check in", carried out completely or not at all.
- **Transaction**: a group of database writes that all succeed or all fail.
- **Business date**: the day the hotel's books are on. It changes when Finance closes the day.
- **Hotel day**: the day it really is at the desk (section 4.4).
- **Folio**: one bill. **Entry**: one line on it, never edited.
- **Kobo**: all money is stored as whole kobo (₦1 = 100).
- **Outbox**: the list of changes waiting to go to central.
- **Idempotency key**: a random label on a button press, so that sending it twice does it once.
- **Epoch**: a random id for one unbroken life of the database. A restore starts a new one.
- **Server-sent events**: a one-way stream from the server that tells screens what changed.
- **WAL**: SQLite's way of writing changes to a side file first, so readers and the writer do not block each other.

---

## 0. The decisions on one page

**What it is.** One program on one PC in each hotel holds the hotel's records. Every desk, tablet and phone talks to it over the hotel's network, with or without internet. When there is internet, it sends a copy to central.

| Subject | Decision |
|---|---|
| Name | Q-Hive, kept in one file. Everything inside the system has neutral names, so a name change never touches data. Search the trademark register before printing, buying or registering anything. |
| Old server | Build a new one. Move over the good parts: ledger, tax, document numbers, safe writing. Its picture of a hotel (one stock number, email sign-in, no groups or approvals) does not fit the new screens. |
| Technology | Node.js 26 and SQLite in the hotel: nothing extra to install or look after. PostgreSQL at central. |
| Front end | Moves into the same repository as the server, so the two cannot drift apart. |
| Last room | The server decides. Two desks can press together; one gets the room and the other is told so. |
| Bills | The guest sees the whole stay from check-in. The books earn it one night at a time. |
| Closing the day | Only a person closes it. If yesterday is still open at 7 a.m., today's guests can still check in and out. |
| Power cut | What the screen said was done is on the disk. |
| Lost PC | Restore on any PC with a printed rescue code. A dead disk loses at most 15 minutes; a stolen PC, an hour if it was online. Central lists payments that need typing in again. |
| Many hotels | The hotel owns its records; central owns licences. No record has two writers. |
| Door locks offline | Check-in never waits for a lock. Codes are fetched in advance for the coming nights. |
| Signature | Each desk chooses: a tablet, a USB signature pad, or its own screen. The choice can change at any time, and old signatures stay as they are. Paper always works. Our advice is to buy a tablet first (about ₦774,000), because the guest can read the whole card on it. |
| Moving the screens | One department at a time. Departments not yet connected are hidden, so real and sample records never mix. |
| Size | 26 parts, about 50 pull requests. The front desk works on real records after Part 9. |

**Needed from Gideon:** the short list in section 13. None of it stops Part 1.

```mermaid
flowchart LR
  subgraph Hotel["Hotel network (works with no internet)"]
    Desk["Desk PCs and managers<br/>web app"]
    Tab["Signing tablet"]
    Pad["Signature pad"]
    App["Android app<br/>(later)"]
    subgraph PC["Hotel server PC, on a UPS"]
      API["Hotel server<br/>(Windows service)"]
      DB[("SQLite<br/>hotel records")]
      Jobs["Background jobs"]
    end
    Disk2[("Second disk<br/>backups")]
    Enc["Card encoder, printers"]
  end
  subgraph Cloud["Central"]
    CAPI["Central API"]
    PG[("PostgreSQL")]
    Files[("Encrypted backups,<br/>update files")]
  end
  TT["TTLock cloud"]
  Owner["Owner away"]
  Desk <-->|HTTPS + live events| API
  Tab <-->|HTTPS + live events| API
  App <-->|same API| API
  API --- DB
  Jobs --- DB
  Jobs --> Disk2
  Desk --- Enc
  Pad ---|USB| Desk
  Jobs -->|outbox, when online| CAPI
  CAPI --- PG
  Jobs --> Files
  CAPI -->|signed licence| Jobs
  Jobs -->|when online| TT
  Owner -->|VPN| API
  Owner -->|separate sign-in| CAPI
```

---

## 1. Reuse, extend or rewrite the old server?

### Decision

**Transplant.** Start a new package, `apps/server`, with a new database schema. Move the old server's sound parts into it one department at a time, with their tests. Delete `apps/local-server` and `apps/web` when the last part has moved.

### Reason

- **The shape is wrong at the centre.** There is one stock number per product (`LS/db/schema.ts:829`), charges belong to one reservation (`:304`), and sign-in is by email. Approvals, groups, fleet, planned maintenance and guest requests have no tables.
- **The rules sit in routes.** `LS/routes/reservations.ts` alone is 1,286 lines. New behaviour means rewriting routes either way.
- **What it costs.** Of about 310 written test cases, about 100 move nearly unchanged. Updater cases (23) are dropped, online card cases (22) are postponed, and the rest are rewritten. Behaviour could be lost silently there, so Appendix B says what happens to each test file, and each part must finish its rows.
- **When evolving would win.** Changing the old server in place is cheaper for sign-in and simple booking, but loses once stock, bills and access change shape, and all three do.

Two servers never run side by side in a hotel. The old one is only a reference. This decision holds if **no hotel runs the old server with real data**. I found no sign of one; Gideon must confirm it. If one does, reopen this section.

### What is worth keeping

| Part | Where | Why it stays |
|---|---|---|
| Transactions | `LS/db/tx.ts` (`immediateTransaction`) | Correct tool for "check, then write". |
| Migration runner | `LS/db/migrate.ts` | Numbered, checksummed, one transaction each. |
| Ledger with reversal rows | `LS/services/ledger.ts`, triggers in `LS/db/migrations/0004_ledger_append_only.sql:67-90` | The database itself refuses to edit or delete a charge or payment. |
| Tax engine | `LS/services/tax/engine.ts`, `posting.ts:57` | Rates have start dates; tax is its own row under the charge. |
| Gapless document numbers | `LS/services/documents`, `documentSequences` at `LS/db/schema.ts:387` | Needed for invoices and receipts. |
| "Check every night, then write any" | `LS/services/availability/inventory.ts:159` | The right method. The counter table behind it goes (section 4.6). |
| Money helpers, masked logs, request ids | `LS/lib/money.ts`, `LS/lib/logger.ts` | Sound. |
| CI, invariant check, API document script | `.github/workflows/ci.yml`, `scripts/` | Extended, not replaced. |

### Faults to leave behind

| # | Fault | Evidence | Checked how |
|---|---|---|---|
| 1 | **A power cut can lose work already confirmed.** The server sets WAL mode but not `synchronous`. The database reopens at level 1 (`NORMAL`). SQLite says commits then ["might rollback following a power failure"](https://www.sqlite.org/wal.html). | `LS/db/client.ts:39-41` | Tested: a new file reads 2 (`FULL`) only until its first write, then 1, and 1 at every later start. |
| 2 | **The night audit closes one day too many.** With one night pending, it closed two days and left the hotel a day ahead. | `LS/services/nightAudit/index.ts:340` (`current <= expected`) | Tested |
| 3 | The audit runs by itself every 15 minutes and marks no-shows. The new front end lets only a person close the day, and only when nothing is open. | `LS/services/nightAudit/scheduler.ts:16-46`; `UI/mock/finance.ts:157`, `:173` | Read |
| 4 | **In production, browsers on the same address are refused.** The allowed-origin list is empty, so the sign-in request gets 403. | `LS/lib/security.ts:105-131` | Tested |
| 5 | The sign-in cookie is marked `secure`, but the server only speaks plain HTTP, so a browser on the LAN would drop it. | `LS/lib/security.ts:134-141`; `LS/index.ts:25` | Read; not tried in a browser |
| 6 | **Backups die with the PC.** The backup key comes from the signing key, which is locked to the PC's name, processor, memory and network card. Backups sit on the same disk, and "offsite" is only marked "pending". | `LS/services/backup/index.ts:100-138`; `LS/auth/keys.ts:71-95` | Read |
| 7 | Restaurant sales paid at the table never reach the payments table, so daily revenue misses them. | `LS/routes/restaurant.ts:271-275`; `LS/services/nightAudit/index.ts:364-384` | Read |
| 8 | A door PIN waits in the queue as plain text, is made with `Math.random`, and an expired lock command updates the wrong record (`item.id` instead of `item.credentialId`). | `LS/services/locks/access.ts:38`, `:110-123`; `queue.ts:36` | Read |
| 9 | The Docker image copies `init.sql`, but start-up reads `src/db/migrations`. | `apps/local-server/Dockerfile:44`; `LS/db/migrate.ts:74` | Read; image not built |

### Department by department

"Covered" means the old model can be moved with small changes. "Needs change" means the idea exists but its shape conflicts. "Missing" means there is no table or route.

| Department and front end records (`UI/mock/`) | Covered | Needs change | Missing |
|---|---|---|---|
| **Sign-in, staff, access** (`accounts`, `staffLogin`, `staff`, `roleAccess`) | Sessions, revocation | Sign-in by email (`LS/routes/auth.ts:28,52`) → username. Permissions are action keys → screens per role, per person, plus level. 15-minute lockout rule. | Temporary passwords, owner's reset code, per-person blocks |
| **Front Office** (`hotel`, `frontOffice`, `rooms`, `extras`, `quickCheckIn`) | Create booking, check in, check out, move, extend (`LS/routes/reservations.ts`) | Single rate and fixed nights; folio tied to one reservation (`LS/db/schema.ts:304`); room charge timing; payments before arrival; discounts recorded as 0 (`LS/services/nightAudit/index.ts:420-428`) | Extras, source, arrival time, vehicle, company, signature, late charges, desk limit |
| **Reservations** (`groups`, `waitlist`, `cancellation`, `bookingPolicy`) | Cancellation policies and refunds | A separate rate calendar and counters → one room count. Fee never above what was paid (`UI/mock/cancellation.ts:24`). | Groups and holds, waitlist, fee waiver by approval |
| **Guests** (`guests`, `guestRequests`, `guestServices`, `guestLinks`) | Name, ID | Address, company, ID expiry, tier, notes, merge | Requests, wake-ups, laundry, meal plans, airport trips, private links |
| **Money** (`finance`, `tax`, `settle`, `invoices`, `ledgerExport`, `payables`) | Ledger, tax, invoices, receipts, credit notes | Three payment methods → the six in `UI/mock/settle.ts`; two-step refund; manual day close | City ledger, write-offs, supplier bills, journal and account codes |
| **Approvals** (`approvals`) | None | None | All |
| **Housekeeping** (`housekeeping`, `roomSignals`) | Room status, found items | Inspections are pass/fail → 12 points, pass at 10, inspector may not be the cleaner (`UI/mock/housekeeping.ts:84-96`) | Assignment, rush, do-not-disturb until, welfare checks, closures by date |
| **Maintenance** (`maintenance`, `ppm`, `power`, `gensetLog`, `load`, `meters`, `changeover`, `permits`, `safety`, `vendors`, `setup`) | None | Four job states and three priorities → nine states, P1 to P4, targets and holds | Parts on jobs, planned work, assets, diesel, meters, permits, safety, vendors |
| **Stores** (`stores`, `requisitions`, `purchasing`) | Suppliers, purchase orders | **One stock number per product** (`LS/db/schema.ts:829`), edited directly (`LS/routes/inventory.ts:64-85`) → a movement ledger for 17 stores (`UI/mock/stores.ts:20-26`) | Transfers, requests, holds for jobs, counts, keepers |
| **Restaurant** (`restaurant`, `dining`) | Menu, tables, orders | Item states; direct payment; stock link | Voids, comps, table bookings, kitchen tickets |
| **Fleet** (`fleet`, `dispatch`, `vehicles`, `fuel`) | None | None | All |
| **HR and teams** (`attendance`, `leave`, `roster`, `teamRoster`, `teams`, `hr`, `handover`, `teamHandover`, `deptSetup`) | Attendance, leave, shifts | Handover is free text → two people sign, cash counted by note | Leave entitlements, teams, department settings |
| **Security** (`access`, `doors`, `staffKeys`) | Lock settings, TTLock adapter, queue | Key life follows the stay; queue faults above | Door events, alarms, remote unlock, staff keys |
| **Messages** (`messages`, `announcements`, `inbox`, `notify`, `activity`) | Chat, announcements | Addressed by role and department | Notifications and the "who is told" table |
| **IT and settings** (`devices`, `system`, `errors`, `settings`, `hotelSetup`, `hotelPrefs`, `property`, `printTemplates`) | Health, backups, error log | First-run setup, price rows | Devices, printers, settings history |
| **Reports** (`reports`, `papers`) | Daily report data | Rebuilt on the new tables | Printed papers kept as issued |
| **Central** (`portalExtensions`) | Organisations, branches, licences | Email sign-in (`CS/db/schema.ts:55-83`); money as decimals (`CS/db/schema.ts:93`) | Record sync, inbox, licence signing, fleet updates |

---

## 2. Technology

| Need | Decision | Why, and what was turned down |
|---|---|---|
| Runtime | **Node.js 26 LTS**, shipped inside the installer | Supported to [April 2029](https://nodejs.org/en/blog/announcements/evolving-the-nodejs-release-schedule). Node 20, used by today's CI and Dockerfile, [ended in 2026](https://nodejs.org/en/about/releases/). Node 24 (security support to [April 2028](https://endoflife.date/nodejs)) is the fallback if a library fails on 26; Part 1 tests this. |
| Language | TypeScript 5.x, strict | TypeScript 7 exists; the move can wait until every tool supports it. |
| HTTP | **Express 5** | Express 4 gets only security and urgent fixes [until December 2027](https://expressjs.com/en/support). Version 5 is active and handles errors from async code. Fastify 5 is as good and also [supported](https://fastify.dev/docs/latest/Reference/LTS/), but moving the kept code and tests to it gains nothing a hotel would notice. |
| Hotel database | **SQLite**, WAL mode, `synchronous=FULL`, one server process | One file, no database service to install, patch or repair at 2 a.m., and simple backup. SQLite allows [one writer at a time](https://www.sqlite.org/wal.html). That suits one hotel, and it makes the last-room rule easy to prove. PostgreSQL is stronger with many writers and several servers, which one hotel PC does not have. **Turn back to PostgreSQL if** the load test in Part 9 shows a normal command slower than 100 ms with 40 desks. |
| Driver | better-sqlite3 13 | Ready-made Windows files [ship in the package](https://www.github.com/WiseLibs/better-sqlite3/releases). Node's own SQLite is still a [release candidate](https://dev.to/fullstackschool/is-nodesqlite-ready-for-production-on-node-26-42mj) in version 26. |
| Central database | **PostgreSQL 18** | Many hotels write at once. Supported to [November 2030](https://www.postgresql.org/support/versioning). |
| Tables and queries | Plain SQL, in migrations and in queries. **No Drizzle** (decided in Part 3) | The tables are written as SQL migrations, so Drizzle would need every table described a second time, and nothing would check that the two agree. The hard queries (counting rooms, holds, one-person-one-row rules) are SQL either way. Every query runs in the tests against a real database file, which finds a wrong column. A handler gives its rows a type once, at the query. |
| Checking input | zod 4, in the shared contract | One definition gives the check, the type and the API document. |
| Live updates | Server-sent events (section 6.3) | One-way, plain HTTP, reconnects by itself. WebSocket adds a second protocol, and screens already send through commands. |
| Background jobs | A `jobs` table and one worker loop in the server | Survives a restart. Redis or a queue product is one more thing to break. |
| Heavy reports | A worker thread with a read-only connection | A long report must not hold up a check-in. |
| Sign-in | Random session token, only its hash stored | Can be ended at once. The old signed tokens need key files and still check a sessions table. |
| Passwords | Argon2id, at least 19 MiB, 2 passes, 1 lane ([OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)), through `@node-rs/argon2` | Slow to guess, even with the database file in hand. |
| Files | A `files` folder named by content hash, listed in the database | Keeps the database small; the hash shows damage. |
| Logs | pino, one file a day, 30 days, personal data masked | Kept from the old server. |
| Tests | vitest on a real SQLite file; Playwright for whole journeys; CI on Windows and Linux | Mocks of the database hide the faults that matter. |
| Installing | **Inno Setup** installer, **WinSW** to run Node as a Windows service | WinSW is [MIT licensed](https://github.com/winsw/winsw). Inno Setup 7 [asks commercial users to buy a licence](https://jrsoftware.org/isdl.php). Docker Desktop is free for [small businesses](https://docs.docker.com/subscription/desktop-license/), but it is made for a signed-in developer and adds a Linux machine to a hotel PC. The old updater needs Docker and says it was never verified (`LS/services/updater/containerSwap.ts:10-20`). |
| Updates | A signed installer that a person runs, with a way back (section 8.6) | A program that updates by itself waits until after the first hotel. |
| Backup | SQLite's online backup to a second disk every 15 minutes, and encrypted to central (section 8.4) | One file, copied while people work. |

Only the server opens the database file, never a desk: WAL [does not work over a network drive](https://www.sqlite.org/wal.html).

---

## 3. Repository, shared contract and the name

### 3.1 One repository

**Decision:** one repository, today called `kr3a7ion/Nexura`. Nexura-UI is imported with its history, then set to read-only.

**Reason.** The server and the screens must change in the same pull request when a record changes. Two repositories need a published package and a version number between them, and that gap is where drift starts.

**When.** At Part 4c. The front end thread agrees. Pull requests 170 to 174 are merged (`main` at `e81cf35`) and it holds no files, so only a short agreed freeze is needed. If Figma Make is still wanted, a script can push a copy of `apps/web` back to Nexura-UI, one way only.

```
<repository>/
  apps/
    web/              the new front end
    server/           the hotel server
    central/          the cloud service
    local-server/     old, removed in Part 26
    web-old/          old front end, removed in Part 26
  packages/
    contract/         @hms/contract: commands, checks, types, screens, events, errors
      brand/          the product name (3.3)
      money/          kobo arithmetic and naira formatting
      client/         typed caller, live events, sign-in, used by the web app
  installer/          installer script, Windows service settings
  docs/server/        this file, decisions, API document
```

`money` and `client` are folders in the contract, not packages of their own, until the Android app needs them. The repository uses pnpm everywhere. Today it has a `pnpm-workspace.yaml` but each app installs with its own npm lock file (`.github/workflows/ci.yml`).

### 3.2 The contract

Each command is declared once:

```ts
// packages/contract/frontOffice/checkIn.ts  (shape only)
export const checkIn = command({
  name: "frontOffice.checkIn",
  screens: ["check-in"],                 // who may call it: anyone who can open one of these
  input: z.object({ bookingId: Id, bookingVersion: Version, roomId: Id, /* ... */ }),
  result: z.object({ stayId: Id, folioId: Id, keys: z.array(z.object({ code: secret(z.string()) })) }),
  refusals: { ROOM_TAKEN: 409, ROOM_CLOSED: 422, ROOM_NOT_READY: 422, SIGNATURE_STALE: 409 },
});
```

**A secret is marked on the field itself, with `secret(...)`.** On the server it is then a `Secret` object, which writes itself as "[secret]" everywhere. Only the one answer to the person who asked shows the text. A list of field names beside the command (an earlier draft) would miss a misspelt name, or a secret that a handler copies into another field.

From this, the server gets its input check, the front end gets a typed function, and a script writes the OpenAPI document that the Android app will use. **They cannot drift**, because the server does not start with a declared command that has no handler, TypeScript fails when a screen sends the wrong shape, and CI fails if the written API document (`docs/server/openapi.json`, written by `pnpm openapi`) is out of date.

### 3.3 The product name is one setting

`packages/contract/brand/brand.json` holds every name a person can see:

| Setting | Used for |
|---|---|
| `name`, `product`, `tagline` | Screens, papers, emails, the owner portal |
| `slug` | Install folder, installer file name |
| `serviceDisplayName` | What Windows shows in its list of services |
| `certificateName` | The name on the hotel's certificate authority |
| `localHost` | The server's local name, such as `hotel.<slug>.internal` |
| `centralUrl`, `guestDomain`, `support` | Addresses and contacts |

The front end, hotel server, central and installer script all read this file at build time. The front end already has such a constant (`UI/brand/Brand.tsx:3`), but about 40 other lines still have the name written out, for example `UI/AuthScreens.tsx:46` and `UI/mock/hotelPrefs.ts:33`. Part 1 adds a CI check that fails when the name appears in code outside this file. It skips `apps/local-server`, `apps/web-old`, the old central code and `docs` until Part 26; the front end's lines are cleaned in Part 4b. The logo files sit in the same folder.

**Inside, everything is neutral and never changes:**

| Thing | Name |
|---|---|
| Packages | `@hms/contract`, `@hms/server`, `@hms/web`, `@hms/central`. All are marked private and linked inside the repository, so a public package of the same name can never be installed by mistake. |
| Database file and data folder | `hotel.db`, in `C:\ProgramData\HMS` |
| Windows service id | `HmsServer` |
| Settings, cookie, headers | `HMS_…`, `hms_session`, `X-HMS-Epoch` |
| Saved try-out records in the browser | `hms.hotel` |
| Sync and hotel ids | Random ids |
| Android application id | Neutral. It cannot be changed after the app is published. |

**What a rename still costs**

| When | Cost |
|---|---|
| Now, before building | Change the file and logo. Rename both GitHub repositories (old addresses redirect; local copies should be updated). |
| Before the first hotel | The same, plus the domain, the sign-in design and test installers. |
| After hotels are installed | Screens, papers and the Windows display name change with the next version. **A hotel keeps the local name and certificate it was given at setup**, because changing them means visiting every desk and tablet. New hotels get the new ones. The old central address must keep answering until every hotel has been moved to the new one by a signed message. Old bills and signed cards keep the old name, as they must. |

**Do not print, buy or register before a trademark search on Q-Hive:** the domain names; the company or trademark filing; the code-signing certificate, if it would carry the product name; the TTLock developer app, app store listing and tax service software registration; data agreements; printed recovery sheets, card holders, stationery and signs. Check the company registry, domains and app stores too.

---

## 4. Server structure

### 4.1 Layers and the one rule

```mermaid
flowchart TB
  R["http: routes made from the contract"] --> X["command runner<br/>session, access, idempotency, transaction,<br/>audit, outbox, events"]
  X --> M
  subgraph M["modules: one folder per department"]
    direction LR
    FO["frontOffice<br/>reservations"]
    HK["housekeeping"]
    MX["maintenance"]
    ST["stores<br/>purchasing"]
    RT["restaurant"]
    FN["finance<br/>approvals"]
    SEC["security<br/>keys"]
    OT["fleet, people,<br/>messages, IT"]
  end
  M --> K["kernel: tax, room nights,<br/>business date, numbers, notify"]
  K --> D[("SQLite")]
  X --> J["jobs after commit"]
  J --> A["adapters: TTLock, central, printers, files"]
```

**The one rule: every business rule lives in `modules/<department>/commands` or in a pure function beside it.** A route only translates HTTP. A screen may repeat a rule to help the user early, but the server's answer is the one that counts.

```
apps/server/src/
  main.ts  config.ts
  http/        app, sessions, errors, live events, static files
  runner/      runCommand, access, idempotency, audit, outbox
  kernel/      db, tx, tax, roomNights, businessDate, numbers, notify
  modules/
    frontOffice/
      rules.ts       pure functions, no database
      commands/      checkIn.ts, checkOut.ts ...
      queries.ts     lists and details for screens
      public.ts      the only file other modules may import
      test/
    reservations/ guests/ housekeeping/ maintenance/ stores/ purchasing/
    restaurant/ finance/ approvals/ fleet/ people/ security/ messages/ it/ property/
  adapters/    ttlock/ central/ printing/ files/
  jobs/
  migrations/  0001_*.sql ...
```

A module writes only its own tables. When check-in needs a room marked occupied, it calls `housekeeping/public.ts` inside the same transaction. A lint check enforces the import rule.

### 4.2 What the command runner does, in order

1. Find the session and device. Refuse if ended.
2. Check access (4.10) and the input's shape.
3. Compare the epoch. If the command has slow, private work, such as hashing a password, look up the idempotency key, do that work, and then repeat steps 1 and 2, because access may have ended meanwhile. Hashing inside the lock would hold up every desk.
4. `BEGIN IMMEDIATE`, which takes the one write lock.
5. Look up the idempotency key. If this command already ran, return the first answer.
6. Run the command. It reads, decides and writes. It never waits for the network.
7. Write the audit line, outbox rows, live events and jobs. A handler reports each record it changed; the runner writes the rest, so no handler can forget one.
8. Commit, then note the last audit line in the mark file (7.1). Only now is the answer sent.
9. Wake the live stream and the job worker.

Because step 6 never waits, another desk is blocked for milliseconds. Anything slow (locks, central, printers) is a job that runs after the commit. Every database connection sets `synchronous=FULL` itself, because SQLite does not remember that setting.

**Jobs.** Jobs of one kind run in turn, and different kinds side by side, so a slow lock service does not hold up printing. A job that fails runs again after 5 seconds, then 10, 20 and so on, up to 15 minutes, and never gives up. It leaves the table only when it has succeeded, so after a power cut it can run twice: **doing a job twice must do no harm.** A failed job can also be overtaken by a later one, so a lock job must look at how things stand now, not only at what it was told.

### 4.3 Money and VAT

- Whole kobo, as integers, in columns named `..._kobo`.
- **VAT is worked out per night and per charge, rounded to the kobo, half up.** Nights still to come use the same calculation as nights already posted, so the total at check-in equals the final total if nothing changes. A test holds this.
- This differs slightly from today's screens, which round VAT on the whole stay to the naira (`UI/mock/tax.ts:20`). For nightly rates in whole thousands there is no difference. For other rates it is up to 52 kobo on a stay of 1 to 10 nights (tested, ₦10,000 to ₦200,000). Screens and papers must show kobo when they are not zero.
- **Discounts are given with VAT included**, as today (`UI/mock/frontOffice.ts:414`). The server takes the VAT part as amount × 7.5 ÷ 107.5, rounded once. The rest is the net part. Both are entries, and together they equal exactly what the desk typed.
- VAT is stored with a start date. State consumption tax, the tourism levy and the withholding rate sit in the same table (`tax_codes`). The first two are only stored: bills get them with Part 12c (5.4). A change never starts in the past.

### 4.4 Business date, hotel day and a day left open

Two dates are kept apart, because a hotel that waits for Finance must still serve guests.

- **Business date**: text such as `2026-06-24`. Only `finance.closeDay` moves it, one day at a time. It dates money.
- **Hotel day**: today's calendar date in the hotel's time zone, but still yesterday's until the day starts (06:00 by default). So a walk-in at 1 a.m. buys last night, unless that day is already closed.
- **Working day**: the later of the two. It dates arrivals and new nights. Leaving has its own rule, below.

| Question | Rule |
|---|---|
| Who may check in? | A booking whose arrival is the working day or earlier. |
| Which nights does a walk-in buy? | From the working day. |
| Is a departing guest early? | Only if departure is after the **check-out day**: the later of the calendar date (from midnight, not 06:00) and the business date. |
| Where does money taken now go? | On the business date, that is, the day still open. |
| Which day does a room night count in? | Its own night, also when a guest leaves while earlier days are still open. If that day is already closed, the open day. |
| When may a day be closed? | From midnight at its end. The front end allows it at any hour (`UI/mock/finance.ts:173`); this is a small change. |
| What blocks closing day D? | Only things that belong to D or earlier: arrivals not dealt with, guests due to leave on D or earlier who are still in the house, and approvals asked for before midnight at D's end. Restaurant bills opened by then join them in Part 15. The refusal (`BLOCKED`) names each one, and what to do. |

**Example, 7 a.m. on the 25th, the 24th still open.** An arrival for the 25th checks in; their first night is the 25th. A guest due out on the 25th leaves as planned, not early; check-out posts their night of the 24th. Cash taken goes on the 24th, which Finance then closes. Nobody's bill changes.

**Several days missed.** Finance closes them one by one, oldest first. Each close handles its own blockers and posts its own nights, and is marked "closed late" when the next day had ended too. If a guest has already checked out, nights ahead of the business date are entered under their own dates and wait there. Managers and Finance see a banner while the business date is behind.

**The clock (Part 8b).** The clock of the server PC can be wrong: a flat battery, or someone who sets it. So the server also counts for itself how much time passes while it runs, and saves that time each minute, also during a doubt. It believes the PC while its clock is at most 10 minutes behind, and at most a day ahead of, what the server expects. **That day is for all moves of the clock together** since the server started or someone confirmed the time, so many small moves can't add up. A PC drifts a few seconds a day and is put right again; the limits grow by a thousandth of the time that passed, so months of that are no doubt. Each move of more than 10 minutes, also by smaller steps together, goes to the audit log, and so does a start after the server was off for longer than that. Otherwise the clock is **in doubt**, and the server **goes on with the time it counted itself**. That time can be too early and never too late, so everything that runs by time simply does not see the wrong clock: saved answers, closed rooms, groups' rooms, offers and the waiting list, late fees, the 24 hours of a request, key times, sign-ins and jobs that failed. Nothing is removed, released, charged or extended because of it.

| When | What still works | What waits |
|---|---|---|
| The clock goes wrong while the server runs | Everything. The server knows the time, because it counted. | Nothing |
| It is in doubt from the start: the server was off for more than a day, or the PC's battery is flat. Nobody can know how long it was off. | Signing in, reading, bookings, bills, payments, approvals | What depends on today's date is refused with `CLOCK_IN_DOUBT`: check-in, walk-in, check-out, leaving early, extending, moving rooms, late check-out, new dates, cancelling, no-shows, offering a room, closing and opening a room, closing the day. The contract marks these commands with `needsToday`. |

- **Setting the PC right is enough.** The doubt ends by itself, and the jobs run.
- **If the PC is right and the server was only off**, someone confirms it with their own password (`it.confirmClock`). The desk may do that for a time up to 31 days after the last one the server knew, so a night clerk alone is not stuck. Only a manager may confirm a time further away, one that is earlier, or any time while the server still knows the right one by its own count: then the PC is likely to be wrong, and it should be set instead.
- **After anyone confirmed a time, a manager closes the next day** and so looks at the date; from then on Finance can close days again. Confirming a time makes every job due again at once, even one that a wrong clock put off for years, and no sign-in lasts longer than 16 hours from then.
- Every screen hears of a doubt and of its end, and the audit log and the server's log keep both. Notices to managers and IT come with Part 21.
- The time zone and summer time of the PC change nothing: times are kept in UTC and shown in the hotel's zone.
- **Known limits.** A jump ahead of less than a day looks like a night without power and is believed, once for each start of the server. So someone who can restart the server and set its clock can still move it a day each time; the audit log shows each of these moves. A PC that sleeps for more than a day while the server runs may be in doubt afterwards, so the installer switches sleep off (Part 11). If a manager confirms a wrong date, what ends by that date does end. The very first start believes the PC.

Clock times are stored in UTC and shown in `Africa/Lagos` by default. The old server used UTC hours for the day (`LS/lib/businessDate.ts:21,59`), so "3 a.m." meant 4 a.m. in Lagos.

### 4.5 Ids and numbers

- Every row has a UUIDv7 as its id. It is unique across hotels, so sync never renames anything, and it sorts by time.
- People see short numbers: `BK-2801`, `FO-2801`, `WO-…`. They come from a counter table inside the transaction. Booking numbers may have gaps. Invoice, receipt and credit note numbers may not: `RCT-00001`, `INV-00001`, one row of numbers for the hotel. The front end counts receipts for each booking and gives an invoice the booking's number; that can't show that one is missing. The number is taken in the command's own transaction, so a refused command gives it back, and the database refuses a document whose number is skipped or used twice. After a restore the count goes on with other letters in front, and `number_series` says why (8.4). So no gap is ever needed.

### 4.6 Rooms: the last-room race

**One table is the truth: `room_nights`**, one row per booking per night.

| Column | Meaning |
|---|---|
| `booking_id`, `night` | Together they identify the row. |
| `room_type_id` | The room's own type once a room is given; before that, the type booked. |
| `room_id` | Empty until a room is given. |
| `rate_kobo`, `bill_folio_id` | The agreed rate, and the bill this night goes to. |
| `occupies` | Is this row holding a room now? |
| `charge` | `planned`, `posted` or `dropped`. |

**Holding a room and charging for it are separate.** A guest who pays for tonight and leaves at 3 p.m. still owes the night (`charge = posted`), but the room can be sold again (`occupies = false`).

- **The same room twice** is impossible. A unique index on `(room_id, night)` covers rows where `occupies` is true and a room is given.
- **Too many of a type** is stopped by counting, inside the write lock, for every night: rooms of the type, minus rooms closed that night, minus occupying rows, minus rooms still held for groups (defined below) and rooms offered to waiting guests (`offered_nights`). This is `nightOf` (`UI/mock/hotel.ts:39`) in SQL, with one change: **the count may go below zero**, and the screens then say "2 over". Today it stops at 0, which makes an oversold night look merely full.
- Every night is checked in the same transaction. The server writes the rows, counts again, and undoes everything if a type is then more overbooked on some night than before. One check thus covers booking, moving and swapping, and a night that a closed room left oversold does not stop the changes that put it right. Overbooking is not offered.
- A walk-in is checked against the type count as well as the chosen room. Today only the room is checked (`UI/mock/hotel.ts:95`), so the last Deluxe could go to a walk-in while a Deluxe booking has no room yet.

**What "held" means.** `group_rooms.held` is the number of rooms promised to a group, of one type on one night, **including rooms already picked up**. The front end's `rooms` means the same (`UI/mock/groups.ts:79`). Two more numbers are worked out and never stored:

- *Picked up*: rows in `room_nights` with this group's `group_id`, this type and night, and `occupies` true.
- *Still held*: `held` − picked up, but never below 0. **After a release it is 0**, whatever `held` says.

Only *still held* goes into the count above. The picked-up rooms are already counted as occupying rows. For 10 Deluxe rooms, none closed and no other bookings:

| Step | `held` | Picked up | Still held | Free to sell |
|---|---|---|---|---|
| Hold 5 | 5 | 0 | 5 | 10 − 0 − 5 = **5** |
| Pick up 2 | 5 | 2 | 3 | 10 − 2 − 3 = **5** |
| Release | 5 | 2 | 0 | 10 − 2 − 0 = **8** |
| One picked-up guest cancels | 5 | 1 | 0 | 10 − 1 − 0 = **9** |

The last step is why a release sets a date and does not lower `held` to 2. With `held` at 2, the cancelled room would go back to the group (2 − 1 = 1 still held) after its hold had ended. Before a release, a cancelled room does go back to the group.

Two desks press "Book" together. Both ask for the write lock. The first books. The second then counts zero and gets "No Deluxe rooms are free on 24 June."

**What each case changes**

W is the working day, and D the departure date. All changes in a row happen in one transaction.

For every check-out and early leaving case, W means the check-out day (4.4). So a guest who leaves at 5 a.m. pays for the night just slept. If that night is still being sold, its row also becomes `occupies` false.

| Case | Exact row changes |
|---|---|
| Booking, no room yet | Insert one row per night: type as booked, `room_id` empty, `occupies` true, `planned`. Two such rows on one night do not clash; the count guards them. |
| Booking with a room | The same, with `room_id` set. The index guards it. |
| Assign a room | Set `room_id` and `room_type_id` on rows from W. |
| **Swap two bookings' rooms** | First set `room_id` empty on both bookings' rows from W. Then set the new rooms. Updating one directly is refused by the index (tested). |
| Move during a stay | Rows from W change `room_id` and `room_type_id`. Earlier rows keep the old room. In a dearer type each of these nights costs at least that type's own price; in a cheaper one the rate stays. |
| Move after sleeping, same day as departure | No rows change; there is no row for tonight. Refused with "extend first". |
| Extend, or lengthen a booking | Insert rows from D for the new nights. Where the booking already has a `dropped` row for a night, revive that row (`planned`, `occupies` true); a second row for the same night is not possible. If this room is taken, the answer lists rooms that are free; choosing one is a move from D. For a booking with no room, one room must be free for the nights it has and the new ones together. **Every added night has its own price for that date, in the guest's rate plan**, before arrival and in the house. A night the group still holds keeps the price agreed with the group. The screen shows each added night's price, and sends the new total the guest was told (`PRICE_CHANGED` when it differs). No night rule stops a guest in the house, as in the front end. The front end takes the price of the last night instead. This choice is the coordinator's for now and **waits for Gideon's answer** (section 13); it is one line, `rateOfAddedNight` in `frontOffice/prices.ts`. Extending into a dearer type costs at least that type's price. |
| Check-out on the due day | Post any `planned` row before W. Before 06:00, the night just slept is still being sold, so its row also becomes `occupies` false. After that no row is left for tonight, and the room was already on sale. |
| **Day use, or leaving on the day of arrival** (before midnight) | Tonight's row: `posted`, `occupies` false. Any later rows: `dropped`, `occupies` false, with the early leaving fee. Tonight is on sale again, and a second guest's row for the same room is accepted (tested). |
| Leave early, after at least one night | Post any `planned` row before W, and free the night just slept if it is still being sold. Rows from W: `dropped`, `occupies` false. Add the early leaving fee (5.3). |
| Late check-out | No row changes; it is a time and perhaps a charge on the booking. The room is on sale for tonight, but no one can be checked into it until the guest is out. |
| Guest overstays | Still in house on D with no row. Shown as "still in room". `checkOut` refuses with the number of nights since the departure (`OVERDUE`). The desk extends, and the nights count from the old departure; or it gives a reason, which is saved on the booking and in the audit log, and those nights are not charged. Closing D is blocked until they check out or extend. **`closeDay` never adds a night of its own**: a night gets its row only from `extendStay`, one row for each booking and night, so it is never charged twice, and the block means none is missed without a reason. If tonight was sold, the extension is refused and the desk moves one of the two. |
| Turnover, same day | The old guest's last row is D−1 and the new guest's first is D, so they never clash. Check-in needs the room empty and clean. |
| Cancel or no show | Rows from the first unused night: `dropped`, `occupies` false. The fee is an entry, not a night. |
| Group hold | `group_rooms`: one row per type and night. `held` is the number promised, and `released_at` is empty. No `room_nights`. |
| Group pick-up | Insert `room_nights` with the booking's `group_id`. `held` does not change. Picked up rises by one and still held falls by one, so the count does not change. When nothing is still held for that type, or the group does not hold it, the pick-up is counted as an ordinary sale. |
| Group release or cut-off | Set `released_at` on the group's rows, by hand or by the job `endHolds` on the first working day after the cut-off. `held` stays as the record of what was promised. Still held becomes 0, so the rooms not picked up go on sale. The picked-up bookings are not touched. |
| Offer to a waiting guest | One `waitlist_offers` row, and one `offered_nights` row per night with the room. The room is then taken for everybody else. A booking from the offer, or its end, deletes the nights in the same transaction. |
| **Close a room** | Insert one `room_closures` row, and one `closed_nights` row per night. A room closed "until fixed" gets nights as far ahead as the hotel takes bookings (365), and a job adds the next ones; reopening deletes the future ones. The job runs every hour and works an hour ahead, so no night is on sale between a new day and its next run. **A room does not open by itself after its last night**: the job keeps it closed until someone reopens it, as the front end does with a job that is late (`UI/mock/roomSignals.ts:275`). Two closures of one room count once. `closeRoom` returns the bookings it hits: those in the room, and on nights when the type is now overbooked also those with no room yet, because one of them will find none. The screens list them as today (`UI/mock/roomSignals.ts:291`). Their rows stay as they are until someone gives another room. Check-in refuses the closed room. A guest already inside must be moved first, or the closure starts after they leave. A guest who should have left before today counts as inside, although no night says so; a room is never removed while anyone is in it. |

**When no single room is free for the whole stay.** 301 may be taken on Monday and 302 on Tuesday, while the count says one is free each night. If the booking names no room, the server first looks for one room free on every night. If there is none, it answers `NO_SINGLE_ROOM` with the best split, for example "301 on Tuesday, 302 on Monday". The desk may choose other dates, or accept the split. An accepted split gives each night its room at once, and the stay is marked "Moves on Tuesday". **A booking is never taken silently that cannot be roomed.** Rooms given later to other bookings can still cause this, so the assignment page lists every stay that has no single room left.

The old server also stopped the race correctly, but kept a separate `sold` counter (`LS/db/schema.ts:201`) beside its room table (`:293`). Two records of one fact can disagree. One hotel's nights are quick enough to count.

### 4.7 Two people editing the same record

Rows a person edits have a `version` number. A form sends the version it opened with. If it has changed, the answer is `409 CHANGED` with the new record, and the screen shows what changed. Commands that only add something, such as "post a charge", do not need it.

### 4.8 Sending twice

- The client makes an idempotency key when the button is pressed, and saves the key, the input and the epoch of that moment in the tab's session storage **until it has a definite answer**. All three are sent again together. **A secret input, such as a password, is never saved there:** after a page reload the person types it again. A key must never be sent again with a newer epoch, or the server could not know it for an old press. After a page reload it asks again with the same key, and the first answer comes back, not a second payment.
- The server saves the key, a hash of the input and the answer in the command's own transaction, for 7 days.
- **Refusals are not saved.** The transaction is rolled back, so the same press can be tried again. After any definite refusal the client makes a new key, because the input will change.
- The same key with different input, or from another person, is refused (`KEY_REUSED`). Secrets are left out of the comparison: from the hash of a short code, the code could be guessed.
- **Secrets are never saved.** The contract marks fields (3.2) such as temporary passwords, the owner's reset code, the rescue code, door codes and guest links as secret. Outside their own hashed or encrypted field, they are left out of saved answers, approvals, audit lines, logs and the outbox. A repeat of such a command answers `ALREADY_DONE`: "Already done. Make a new code if you did not see it."
- **Signing in uses a new key for every send.** Its answer is a cookie, which cannot be repeated, so the same key gets `ALREADY_DONE`. Before the live stream is open, the epoch comes from `GET /v1/setup/start`, which needs no sign-in.
- After a restore, an old key arrives with an old epoch. The server answers `SERVER_RESTORED` and the screen says what to check (section 8.4). It does not try again by itself.

### 4.9 Errors and lists

```json
{ "error": { "code": "NO_ROOM_LEFT", "message": "No Deluxe rooms are free on 24 June.",
             "field": "roomTypeId", "details": { "nights": ["2026-06-24"] }, "requestId": "01J…" } }
```

| Status | Meaning |
|---|---|
| 400 | The input has the wrong shape. |
| 401 / 403 | Not signed in / not allowed. |
| 404 | No such record, or not yours to see. |
| 409 | Someone else got there first, or the record changed. |
| 422 | A hotel rule says no. The message is the plain sentence the screens show today. |
| 413 | Too much was sent at once. |
| 429 | Too many tries. |
| 500 | A fault in the server. Nothing was saved. The request id finds it in the log. |
| 503 | Being updated or starting. Try again. |

The front end's refusals are already plain sentences returned by its functions, so `message` takes their place without new screen text.

Lists return `{ items, next }`. `next` is a marker for the following page, not a page number, so new rows do not shift pages. The limit is 50 by default and 200 at most. Filtering happens in SQL; the old server read whole tables and filtered in memory (`LS/routes/reservations.ts:352`, `:416`).

### 4.10 Access

Access is data, in three layers. All must allow it.

1. **Screens.** Which departments and screens a role opens at the start is in `packages/contract/people/departments.ts`, the same list the menus use. `role_departments` and `role_closed_screens` hold only what a manager changed, so an update can bring a new screen without touching a hotel's choices. `person_blocks` takes screens away from one person (`UI/mock/roleAccess.ts`, `UI/mock/staff.ts:84-89`). **A command names the screens it belongs to, and whoever can open one of them may call it.** When a manager changes screen access, the server follows with no second list to maintain.
2. **Duty.** Some commands also need a level or post: Finance to close the day, a store's keeper for a count, a supervisor to verify a job. These rules are in code, copied from the mock files.
3. **Separation.** Nobody approves their own request, inspects the room they cleaned, or signs both sides of a delivery.

**A change works at once, also for people already signed in.** Every request and every live event is checked against today's access. Changing someone's access sends their open screens an `access` event; they drop the lists they may no longer see and load the rest again. Closing an account, resetting a password or ending a session closes its live stream immediately. Managers open everything, always, so nobody can close the access screen to them. The hotel cannot lose its last manager: only a hotel manager who is signed in can close another one's account or change their role, and nobody can do it to themselves.

Who may give a command is one of five: whoever opens a named screen; everyone signed in; "self", which also works with a temporary password (only for one's own sign-in); "public" (signing in, the reset code, creating the owner, and pairing a tablet with its code); and "tablet", a tablet that is paired with a desk (10.5), which is no person and can do nothing else. A test holds the full list of the last four, so that none is added by accident.

**Where the server is stricter than the mock files** (the front end must follow in Part 4c):

- Only a manager resets HR's password. The mock lets IT do it (`UI/mock/accounts.ts:137`), and IT could then sign in as HR and change roles.
- Only a hotel manager resets the password of someone at level Manager, marks a manager, IT or HR as left, or changes a hotel manager's level. The mock lets HR do all three.
- A department's manager cannot open a screen again that HR or a hotel manager closed for a person.
- Only a department's manager, HR, IT and hotel managers read the staff list with its blocked screens. The Department team screen is open to everyone, but the server refuses its list to ordinary staff.
- "HR" means the HR sign-in role, not the department on the staff record.
- Changing someone's role works at once, not at their next sign-in.
- "Remove a new account" works only if the person has never signed in. In the mock it also works after a password reset.
- Common passwords, and ones with the username in them, are refused.
- The owner exists from the first step of setup, and the reset code is shown then. The other steps are done as a signed-in manager.

### 4.11 Approvals

An approval row stores the command's name, its checked input, who asked and why. Approving runs that command in the same transaction as the decision, with both names on it. The command runs inside a savepoint, which is a transaction within a transaction. If it can no longer be done (the guest has left), only its own writes are undone, and the request is saved as "too late", as in `UI/mock/approvals.ts:81`. Kinds: rate override, discount, void, comp, refund, write-off, tax withheld and purchase over the limit, and one without money: going into a room that is not to be disturbed (Part 13a). Check-in and check-out never create one.

How it was built (Part 7b, `modules/approvals`):

- **Trying first.** When someone asks, the change is made and undone at once, so nobody is asked to approve what can't be done. When someone approves, everything is checked again on the bill as it is then.
- **A request never changes.** Asking for the same again closes the waiting request as "replaced" and makes a new one. The front end changes the waiting one in place, and a manager who is looking at ₦10,000 could then approve ₦500,000.
- **Two people.** The server asks who could have been signed in as the asker, and who could be signed in as the approver. If anyone is in both, someone else must decide (`samePerson`, over the table `password_givers`).
  - *The approver's side has no end.* It is the approver, who made the account, who gave its last password, and in the same way everyone behind those at the time they did it. So whoever asks never uses an approver account they made or reset, also through accounts in between. A password from somebody else, or the owner's reset code, ends what a reset gave, not who made the account.
  - *The asker's side goes back one day.* It is the asker, and whoever made the account or gave its password in the last 24 hours, through accounts in between that are also less than a day old. It is taken at the moment of asking, so a later reset hides nothing.
  - *Not every shared maker counts.* The owner is behind every account of a hotel. If that alone were enough, a new clerk, or one who forgot a password, could get no yes from anybody for a day. When HR or IT, whose own accounts are older than a day, makes or resets the clerk, a manager can approve at once, also in a hotel with one manager. When the owner does it, neither the owner nor a manager the owner made can, for a day.
- **What stays possible after a day.** Someone who may make accounts can make a clerk, wait a day, ask as that clerk and approve as themselves. The same goes for a fake IT or HR account: once it is a day old, a clerk it makes can ask at once, and whoever is behind it can approve. A computer can't tell such a clerk from a real one. The rule makes it take a day and a name on the staff list, and the audit log keeps the proof for ever.
- **To find a made-up clerk later,** this query over the audit log follows the same chain, for accounts and resets, however old. `both` is who could have asked and approved, and `hours` is how long before the approval the oldest step from the asker to them was. The owner made everyone, so an honest hotel has rows too; the shortest times come first and are the ones to look at, with names nobody on the floor knows. No screen shows the audit log yet; it comes with IT (Part 22).

```sql
WITH RECURSIVE
  given AS (
    SELECT n, at, record_id AS person, command = 'people.createUser' AS is_new, CASE WHEN command <> 'people.useResetCode' THEN person_id END AS giver
    FROM audit_log WHERE record = 'person' AND command IN ('people.createUser', 'people.resetPassword', 'people.useResetCode')),
  yes AS (
    SELECT d.record_id AS id, d.after ->> '$.number' AS number, d.at, d.after ->> '$.askedBy' AS asker, d.after ->> '$.decidedBy' AS approver, q.n AS asked_n, d.n AS decided_n
    FROM audit_log d JOIN audit_log q ON q.record = 'approval' AND q.record_id = d.record_id AND q.before IS NULL
    WHERE d.record = 'approval' AND d.after ->> '$.status' = 'approved'),
  who (id, side, person, before, oldest) AS (
    SELECT id, 'asker', asker, asked_n, at FROM yes
    UNION SELECT id, 'approver', approver, decided_n, at FROM yes
    UNION SELECT w.id, w.side, g.giver, g.n, min(w.oldest, g.at)
    FROM who w JOIN given g ON g.person = w.person AND g.n < w.before
    WHERE g.giver IS NOT NULL AND (g.is_new OR g.n = (SELECT max(n) FROM given WHERE person = w.person AND n < w.before)))
SELECT y.number, a.name AS asked, d.name AS approved, s.name AS both, (y.at - max(x.oldest)) / 3600000 AS hours
FROM yes y JOIN who x ON x.id = y.id AND x.side = 'asker' JOIN who z ON z.id = y.id AND z.side = 'approver' AND z.person = x.person
  JOIN staff a ON a.id = y.asker JOIN staff d ON d.id = y.approver JOIN staff s ON s.id = x.person
GROUP BY y.id ORDER BY y.at - max(x.oldest)
```

- **A request outlives its asker.** If they have left, the request says so with their last day (`askerLeftOn`), and it can still be approved: the guest may be owed the money.
- **An approver decides on their own screen, signed in as themselves.** Nobody types a manager's password at another desk (front end PRD, A1).
- **Who decides** (`department_approvers`): hotel managers always, and the roles and people a hotel manager chose. Somebody chosen by name stops deciding when they get another role. A request belongs to Finance when Finance asks, and otherwise to the Front Office. Those who decide by their post (Security leads, the head of Maintenance) come with those departments.

> **Conflict to know about.** The settled rule is that approvals are only for money. The front end's PRD A2 lists two exceptions: a front-desk remote door unlock and vehicle requests. Both are kept as separate department decisions, `security.decideUnlock` and `fleet.decideRequest`.

### 4.12 Audit log

One table that is only added to: who, device, command, record, before and after, business date, time. Each line holds the hash of the line before, so a removed or edited line shows. The server checks the whole chain at each start (about a second for 200,000 lines), writes a fault to the log, and starts anyway. The business date is the day that was open when the command began. Fields marked secret are left out and ID numbers are masked. The front end's activity list becomes a view of it. The last hash of each day goes to central, so even someone with the database file cannot quietly rewrite an old day.

---

## 5. Data model

Every table has `id`, `created_at`, `created_by`. Tables people edit have `version` and `updated_at`. Central adds `hotel_id` to every table; at the hotel it is one constant.

### 5.1 The centre of it

```mermaid
erDiagram
  GUESTS ||--o{ BOOKINGS : makes
  BOOKINGS ||--|{ ROOM_NIGHTS : "one per night"
  ROOMS ||--o{ ROOM_NIGHTS : holds
  ROOM_TYPES ||--o{ ROOMS : has
  GROUPS ||--o{ GROUP_ROOMS : holds
  GROUPS ||--o{ BOOKINGS : includes
  BOOKINGS ||--|{ FOLIOS : "guest bill, company bill"
  GROUPS ||--o{ FOLIOS : "group bill"
  ACCOUNTS ||--o{ FOLIOS : pays
  ROOM_NIGHTS }o--|| FOLIOS : "billed to"
  FOLIOS ||--o{ FOLIO_ENTRIES : lists
  FOLIO_ENTRIES ||--o{ FOLIO_ENTRIES : "tax or reversal of"
  PAYMENTS ||--|{ PAYMENT_ALLOCATIONS : "split over"
  FOLIOS ||--o{ PAYMENT_ALLOCATIONS : receives
  POS_ORDERS ||--o{ PAYMENT_ALLOCATIONS : receives
  BOOKINGS ||--o{ KEYS : opens
  BOOKINGS ||--o{ SIGNATURES : signs
```

### 5.2 A booking and a stay are one record

`bookings` has a `status`: confirmed, in house, departed, cancelled, no show. The front end keeps a booking in different lists as it moves (`ARRIVALS`, `LATER`, `STAYS`, `DEPARTED`, `NO_SHOWS`, `CANCELLED` in `UI/mock/frontOffice.ts`) but keeps the same number, so these lists become filters.

### 5.3 Bills: room nights, deposits, companies, groups and fees

The front end puts the whole stay on the bill at check-in (`UI/mock/frontOffice.ts:273`), then counts one night's revenue at each close (`:505-513`). The old server posts one night at each audit (`LS/services/nightAudit/roomCharges.ts:3-15`).

**Decision: the ledger gets one entry a night. The bill shows the whole stay.** The bill is posted entries plus `planned` nights, grouped as "Deluxe Room 205 × 3 nights". Closing day D posts every `planned` night up to D with its VAT; check-out posts any that are owed. Revenue lands on the night it was earned, and there is no second set of figures to reconcile.

A rate change alters `planned` rows. If the approval covers the whole stay, posted nights get a reversal and a new entry.

**Which bill.** A folio belongs to a booking or a group, and names who pays: the guest, the group or a company account.

| Case | What happens |
|---|---|
| **Deposit before arrival** | The guest's folio opens **with the booking**, not at check-in. The deposit is paid onto it and is still there at check-in. |
| **Company pays** | The booking gets a second folio, paid by the account: one for each purchase order (`FO-2801-2`), so a new order never overwrites the last. `billCompany` points the chosen `planned` nights and extras at it (`bill_folio_id`) and moves posted entries with a pair of lines, out of one and into the other. Nights posted later go straight to it. The credit limit counts the planned nights too. Personal extras can stay with the guest. What the guest already paid for these lines goes along as money, not as a new receipt (`UI/mock/finance.ts:53-67`). |
| **Group bill** | A group has its own folio for hall hire, transfers and its deposit (`UI/mock/groups.ts:9-17`). A setting on the group says who pays for rooms: the group's bill or each guest's. When it is the group's, a pick-up puts the nights that the group still holds on its bill. Any other night is the guest's own, until somebody moves it. |
| **Leaving early** | Unused nights are dropped, so no negative line is needed. A fee entry "Fee for leaving early" is added: `earlyPct` of one night (50% by default, `UI/mock/bookingPolicy.ts:9`), with VAT. The first night is always paid. |
| **Cancelling, no show** | The fee is an entry on the booking's folio, never above what was paid (`UI/mock/cancellation.ts:24`). The rest of the deposit is a refund. When a group or a company pays for the first night, the whole fee goes on its bill instead, and the screen tells that amount (`billedKobo`). |
| **Company deducts withholding tax** | The receipt on the account has two parts: cash received and tax withheld, with the certificate number. Together they clear the invoice. |

**In the journal.** The front end's chart has only "Guest ledger" for money owed by guests (`UI/mock/ledgerExport.ts:12`), so one account is added: **Advance deposits**, a liability, because the hotel owes a guest their stay until it is given.

| Event | Debit | Credit |
|---|---|---|
| Deposit on a future booking | Cash, card or bank | Advance deposits |
| The first line in the books of a guest's or group's bill: all that was paid on it before | Advance deposits | Guest ledger |
| A night is posted | Guest ledger | Rooms, and VAT |
| Payment in house | Cash, card or bank | Guest ledger |
| Billed to a company | Company accounts | Guest ledger |
| Company pays, tax withheld | Bank, and Withholding tax receivable | Company accounts |
| Cancelled with a fee | Guest ledger | Cancellation income, and VAT |
| A refund is approved | Guest ledger | Refunds to pay |
| A refund is handed over | Refunds to pay | Cash, card or bank |
| A discount, with the VAT taken off it | Discounts, and VAT | Guest ledger |
| A write-off | Write-offs | Guest ledger, or Company accounts |

**How it is written (Part 8b).** `finance/days.ts` adds up what is dated on the day, in four parts: charges, payments, refunds and deposits. Each part must balance by itself, and the database refuses to close a day whose parts do not. Payments are added up apart from the bills they are on, so a payment that is on no bill would show. A payment that is split or moved has a date for each part, so a later move does not change an old day. Lines that move between bills cancel out. Besides Advance deposits, the front end's chart lacks Company accounts, Withholding tax receivable, Refunds to pay, Discounts, Cancellation income and Write-offs; `gl_accounts` has a code for each. The opening deposits of a day are what the saved journals hold, so after an upgrade the first close takes in the deposits from before.

### 5.4 The other tables

Appendix A gives every front end record file and the table it goes to. Four rules hold for all of them:

- **Every sale is a payment.** A payment is split over folios, restaurant orders and company accounts through `payment_allocations`. This closes fault 7 and allows part cash and part card on one receipt.
- **Stock is a list of movements.** Taking parts for a job makes a hold. The parts leave stock only when a supervisor verifies the job (`UI/mock/stores.ts:191`). `stock_balances` changes in the same transaction as each movement, and a nightly check compares the two. Quantities are whole thousandths, for litres and kilograms.
- **People have ids.** A staff record and a sign-in are separate: a cleaner may have one and not the other.
- **Closing a day writes `journal_lines`** from that day's entries. Debits must equal credits, or the day does not close. Part 12 adds account codes and the export.

**Property (Part 5).** How the front end's rules became tables:

- **Every price has a first night**, and holds until the next one: `room_type_prices` and `rate_plan_prices`. A plan has either no price of its own, and then sells each type at the type's price, or a price given for one type, and the others keep their ratio to it, to the whole naira (`planRate` in `UI/mock/property.ts`). `rate_days` holds a price for a single night.
- `night_rules` closes a night to new bookings, or asks for a shortest stay, for one type in every plan. It changes no count. In the front end this lasts only while the screen is open.
- A plan's "dates", such as "Fri–Sun", are words only, as in the front end. The server does not act on them.
- `settings` has one row for each group of values (`details`, `bookingPolicy`). The audit log is the history until Part 22b.
- The time zone, the hour the day starts (06:00) and how far ahead bookings go (365 nights) are fixed in the code. No screen offers them.
- **Stricter than the front end:** only a hotel manager changes types, rooms, prices, night rules, terms, extras and tax, and Part 22b adds IT. There, anyone who can open the screen may. This is setup, which 22b refuses to a department's manager; and otherwise the desk could avoid a rate approval by changing the plan. A room is also not removed while a booking without a room needs it.
- The extending job sends no live event. A screen loads its counts again when the working day changes, because every night on it moves then.

**Bookings, guests and the first money records (Part 6a).** How the front end's rules became tables:

- **What is fixed when a booking is made:** the price of each night (`room_nights.rate_kobo`) and of each extra (`booking_extras`), before tax. Later price changes do not touch them. **The tax is not fixed:** each night has the VAT in force on that night (4.3), so a new VAT rate that starts before the stay changes the total. An extra has the VAT of the day of arrival.
- The price always comes from the rate plan. The front end lets the desk type an agreed price; that is a rate override, which needs an approval, so it comes with Part 7b. The screen sends the total the guest was told, and a different one is refused as `PRICE_CHANGED`. Ending a booking works the same way, with `FEE_CHANGED`.
- `rooms` in a command is a list: a room and its first night. One entry is one room, more are an agreed split, none is "given later". Before arrival a room must be of the type booked; an upgrade is a move at check-in or later. So two bookings swap rooms only within one type.
- **Changing dates** is `changeDates`, apart from `changeBooking`, which changes the guests, source, arrival time and requests. Nights that stay keep their price and room; added nights are sold at today's price. The screen sends the new total the guest was told. A stay that gets shorter must still be as long as the shortest stay of its nights; leaving early after check-in is another command, and is never refused for this. The new departure must be after the working day (`IN_THE_PAST`); a guest who is late may still stay less long. A night closed to new bookings does not stop a guest who already has it. The front end has no such action yet.
- **The smallest money records** are `folios` (one for each booking, opened with it), `payments`, `payment_allocations`, and `folio_entries` for a cancellation or no-show fee and its VAT. Part 7a added the rest (below). Until refunds come with Part 7b, the part of a deposit to give back stays on the folio as owed to the guest. A booking's folio has its number: `BK-2801` and `FO-2801`.
- **The fee** is a share of the first night's price, and that share includes VAT, as in the front end (`UI/mock/cancellation.ts`). `booking_endings` keeps the fee by the hotel's terms, the part that was kept, and the reason. **Moving does not take a fee away.** If the dates change when it is already too late to cancel for free, `bookings.late_rate_kobo` keeps the first night's rate for good. From then on the cancellation percentage always applies, on the higher of that rate and the first night's rate now; a no-show uses the higher rate too. A booking still in its free time gets the deadline of its new date.
- **Finding a guest again** needs the same name with the same phone, or with the same email when one of the two has no phone, because many guests can book with one agency's email. Or the desk picks the profile, and then the name must be the one on it: a booking never renames a guest. The front end also accepts a name alone when one of the two has no phone; two people can share a name, so the server does not. Two profiles can be joined; the second is then deleted, and its bookings and notes move. Both allergies are kept, and any other detail that differs is written in the note.
- **The ID is taken at check-in** (Part 8a, below), not with the booking. The blacklist mark waits: no screen sets it.
- **The audit log says which of a guest's details changed, not what they are,** and leaves out a booking's requests. The log can never be cleaned, and a guest may ask to be forgotten (9.4).

**Groups and the waiting list (Part 6b).** How the front end's rules became tables:

- **A group's guests are bookings.** The front end's rooming list is names with a room. Here each name becomes a booking with the group's `group_id` (`pickUpGroupRoom`), so the price told, the number of guests, the profile, the deposit, the shortest stay and the cancellation fee follow the same code as any booking. There is no `group_guests` table. A guest with no phone of their own is booked with the organizer's.
- **The price is agreed when the rooms are held** (`group_rooms.rate_kobo`), from the group's rate plan, and the total is told. A guest who takes a held room pays that price, whatever changed since: a new price, a closed night, a longer shortest stay, or a plan that was switched off. Three limits keep this fair: a guest who stays shorter than the group must meet the shortest stay; a night the group does not hold, a guest beyond the promised number, and any guest after the release are ordinary sales; and shortening the group itself must also meet the shortest stay. More rooms on a night still held join at the agreed price of that night, because a type has one price per group and night.
- **The cut-off is the last day the rooms are held**, never after the day of arrival. A release is for the whole group. Nothing holds the rooms again by itself: `changeGroupRooms` does, with a new cut-off, if they are still free, at today's price.
- **Unnamed rooms have no cancellation fee**: the hotel promised them until the cut-off. `cancelGroup` first asks for the guests' own bookings to be cancelled, each by its own terms. A penalty agreed in a contract is a charge on the group's bill.
- **The group's bill** is a folio that belongs to a group instead of a booking (`FO-GRP-001`). `rooms_paid_by` says who pays for the rooms. When the group does, its guests owe no deposit for the nights it holds. A payment has no upper limit, because a group pays before its guests are named.
- *Active* and *departed* follow from the dates. Only tentative, contracted and confirmed are set by hand.
- **An offer keeps the room.** The front end has no offers: it shows who could have a room, and another desk may sell it during the call. Here `offerRoom` takes a room off sale for one guest, with a time to answer (2 hours unless the desk says otherwise, at most 72, and never past the day of arrival). The time can't be started twice. `offered_nights` has the key (night, room), so two guests can't be offered one room, whatever the code does.
- **Passing on.** When an offer is declined, gets no answer or runs out, or the guest leaves the list, the room goes to the next guest who wants that type on some of those nights. Each guest has one turn for the same nights. The new offer has no time to answer until someone tells the guest and presses "Offer room"; otherwise an unattended night would cost everybody their turn. So the job makes one new offer, however long the server was off. An offer that nobody has told the guest about within 24 hours, or by the end of the day of arrival, is withdrawn by the job: the room goes on sale, the guest keeps their turn, and it does not pass on. The desk can withdraw one sooner.
- The order is the list's. A guest whose last offer came to nothing is served after everybody else. A cancelled booking does not make an offer by itself: the list shows who can have the room.
- A room closed for repair while it is offered can't be booked. The desk withdraws the offer and makes another.
- The list stays in the hotel. The audit log leaves out names, phones, emails and notes of groups and waiting guests. An entry is deleted when it is booked or removed, or 7 days after its nights.

**Bills, payments and documents (Part 7a).** The code is in `modules/finance`:

- **One sum for a bill:** its entries, plus the nights and extras still to come, both with the same VAT calculation (4.3). So the total told at booking is the final total when nothing changed. VAT is worked out for each night and each charge to the kobo, and is an entry of its own. The front end rounds the VAT of a whole stay to the naira, which hides kobo from the tax report. A fee is told with its VAT, which is then taken out of it, rounded once.
- **An entry is only added.** The database refuses to change or delete one. A second entry of exactly the opposite amount on the same bill answers it, once. The same holds for payments, allocations, receipts, invoices and the bill itself: who pays it never changes, its lines move instead.
- **Every amount is told first.** The screen sends the total it showed for a charge, a move or an invoice, and what was due for a payment. If that has changed, it is refused. So two desks that both see ₦37,625 due do not both take it. A guest may still pay ahead when the desk means it. After a stay or a group has ended, only what is owed can be paid.
- **`moveCharges`** moves lines between a guest's own bill, a company's bill for that stay and the bill of the guest's group, and nowhere else. A line on an invoice stays until there is a credit note. The guest's own money goes along with their lines; from their own bill, only what is left over there. Money that a company or a group paid never becomes the guest's. **When a stay ends or gets shorter, the guest's unspent money returns** from the bill of a group or a company to their own, so what is owed back to them is always there. This also does the work of `billGroup`, which is gone. `finance.takePayment` serves guests, groups and companies, so `reservations.takeGroupPayment` is gone too.
- **The late fee can't be moved away.** It belongs to whoever was paying for the first night when it became too late to cancel for free. The first change after that saves them in `bookings.late_folio_id` (empty: the guest), and no later move changes it. So a room that a company takes over after that time stays the guest's risk: the fee is then at most what the guest paid. A booking made too late to cancel for free belongs from the start to whoever pays when it is made: a group for its guest, otherwise the guest. The front end charges such a guest nothing. The fee is not held against the credit limit, because it is owed in any case.
- **Changing who pays for a group's rooms** counts for guests picked up afterwards. Nobody already booked is charged without being told; the desk moves their nights.
- **The credit limit** is checked in the same transaction after each addition, so two desks can't pass it together. What adds no debt, such as a move between two orders of one company, is never refused. It counts everything the company owes and will owe. The front end checks only at check-out. An account has an address and a TIN, which an invoice needs, and only Finance and managers open or change one or take a company's money.
- **A document is saved as it was handed over**, with the hotel's details, the tax and the totals of that moment. It is never made again from the bill. The receipt style joins it in Part 22c; until then every document has the first style. One receipt may have several payments, such as cash and card. Money taken before Part 7a has none.
- **An invoice has only what was charged already**, and each entry is on one invoice at most. Money pays the older invoice first.
**Corrections (Part 7b).** Discounts, voids, agreed rates and refunds:

- **The desk's limit is ₦5,000 with VAT for a whole stay** (`DESK_LIMIT_KOBO`), the same for every role, as in the front end. All discounts and voids of the stay count together, on every bill it has, also those a manager approved. A discount on a group's bill names no guest, so it counts for the group and for every guest whose charges are or were on that bill: a charge that moves does not bring a second ₦5,000. The front end counts voids line by line, so a large one could be done in small steps. A group's own charges have a limit of their own.
- **A discount** has its VAT in it (4.3). It is only for what was charged; for nights to come there is the rate. So a guest who gets a discount and then cancels is not owed more than they paid.
- **No bill goes below zero.** What was charged and is on no invoice yet must cover the discounts, after a discount, a void, another rate and a move. So a charge can't be moved away from its discount; the discount can go along.
- **A void** answers whole lines and their VAT, and both stay on the bill, with the reason. A cancellation or no-show fee, and any line on a closed bill, always needs a yes. This is also how a fee is given up; the front end calls that a write-off.
- **An agreed price** (`changeRate`) is one rate for every night of the stay, higher or lower, and always needs a yes. The old price holds meanwhile. Nights already charged are answered and charged again. The total told is part of the request, so other dates make it "too late". It does not lower a fee that is due already.
- **A refund** always needs a yes. At most what was paid above the bill can go back, and only money that was paid on that bill: what a guest paid and a moved charge took along to a group's or company's bill is still the guest's, and goes back from the guest's own bill; and for a guest who has not come, never what the hotel may keep as a late fee. **It leaves the bill when it is approved**, so nobody can spend it or ask for it again; it then waits in `refunds` until it is handed over, once. The money goes back the way it came, the latest payment first, with one refund for each way; card and cash may also go back by bank transfer, but card money never as cash. The front end lets the desk choose any way. Finance pays any refund, the front desk only those of guests in house, and only Finance asks for a company's.
- The screen asks for the refund after a cancellation (`owedBackKobo`). The front end does it in one step.
- **When nights and extras are charged:** extras at check-in, and each night when its day is closed, or at check-out if that comes first. A discount for a guest in the house first charges the nights already slept, so the desk can give one on the last night before check-out.

**Closing the day (Part 8b).** `finance/commands/closeDay.ts` does all of it in one transaction: it charges the nights that guests in the house have slept, writes the journal and the day's figures, moves the date, and keeps rooms closed whose repair runs over.

- The screen sends the day it shows. So pressing twice, or at two desks, closes one day once; the other press hears `ALREADY_CLOSED`.
- Whoever may open the "Close the day" screen may close a day. There is no second check by role.
- **A closed day never changes.** The database refuses a bill line, payment or refund dated on it. What is put right later counts on the open day.
- `finance.openDay` shows what stands in the way, the nights that will be charged and the journal so far. `finance.closedDays` shows the days that were closed.
- `business_days` keeps the rooms sold, the rooms that could be sold and what all bills owed, as they were then.

**Finance (Part 12a).** Company accounts, credit notes, write-offs and the accountant's file. The code is in `modules/finance`:

- **A company pays its account, with one receipt for many bills** (`receiveOnAccount`). The screen says how much goes to each bill and what each one owed, and no bill takes more than it owes. There is no `account_receipts` table: this is an ordinary payment, so bills, refunds and the journal count it as they count any other. `takePayment` still works for one bill of a company, and no longer takes more than is owed on it either. When a company sends more, the message says to book and bill what the rest is for, or to send it back.
- **Withheld tax is a way to settle, like cash**, with the number of the certificate as its reference. It can come with the money or later; until then the company owes it. It is never given back as money, because the hotel never had it. Finance says how much of it belongs to each bill.
- **One person can settle at most a tenth of a bill as tax withheld**: 10% of what was charged on it before VAT, all its tax together. 10% is the highest rate that fits a hotel. Above that, `recordWithheld` asks for another person's yes. Otherwise anyone in Finance could clear a whole debt with an invented certificate. Charges can't leave a bill if its tax would then be above a tenth of what stays (`TAX_TOO_HIGH`).
- **A certificate is known by its number, for each company** (`tax_certificates`), however the number is typed. It has its own amount and can settle several bills, in one payment or several, but together never more than that amount. The database refuses it too.
- **Tax that was entered by mistake is taken back** with `takeBackWithheld`, always with another person's yes. The company owes it again and the certificate is free for that amount. If nothing else uses the certificate, its amount can then be entered anew.
- **The server does not work out the tax withheld.** Finance enters what the certificate says. The rate in `tax_codes` is for the screen to suggest. It starts at 2% from 1 January 2025; the front end still shows 5%.
- **On one bill, money and write-offs go to the oldest invoice first.** So what is left on an invoice is worked out and never stored, and nobody chooses among the invoices of one bill. A bill is one stay and one purchase order, so it rarely has more than one.
- **Terms are days on the account** (30 unless Finance says otherwise). An invoice says its last day to pay and keeps it. What is owed is shown by how late it is: not due, 1 to 30, 31 to 60, 61 to 90 and over 90 days, and what is on no invoice yet. An invoice from before this part says no day and counts as due at once. **A line counts from the day it was first due to that company**, also when a credit note took it off, or it moved to another bill and was invoiced again. So a credit note and a new invoice never make an old debt look new. The new paper shows that first day too.
- **A statement is made from the bills**, a line for each bill and day, payment and refund, so it agrees with the journal. It also lists the invoices that are not paid.
- **A credit note takes whole lines off an invoice**, with the tax they were charged with, also when the rate has changed. The invoice stays as it was handed over. The lines are then on no invoice, and can be voided, moved or invoiced again. The credit note by itself makes nobody owe less, so it needs no second person; the void does. Only Finance and managers make one. Credit notes have their own numbers, without gaps (`CN-00001`).
- **A void, a write-off and a refund are not credit notes here.** The front end lists all three as such. Only a change to an invoice needs one: a write-off says that the money will not come, and leaves the sale, its tax and the invoice as they are.
- **A write-off** always needs a yes, and covers at most what was charged and not paid. If the debt is paid after all, a void of the write-off brings it back, again with a yes. While a write-off is on a bill, nothing may bring the bill below what was paid: a debt that was given up must not become a refund.
- **The accountant's codes** are in `gl_accounts`; the four-digit codes it starts with are examples. A new code counts for later exports.
- **Only closed days are exported**, because they never change. The front end also exports the open day, which could then be brought in twice with other amounts. The open day is still shown. `journal_exports` keeps who took which days. The codes and the export are for Finance and managers. If an account has no code, nothing is exported (`NO_CODE`).
- **What a company owes, how late it is and for which guests** is only for the Finance screens (`finance.accounts`). Whoever checks guests in or out gets the names of the companies (`finance.accountNames`).

**Not in Part 12a**

- **State consumption tax and the tourism levy are stored and not charged**, as in the front end. To charge them, each needs an entry, a line on the papers and a journal account of its own. That is Part 12c, after an accountant has said how they are worked out.
- Money paid too much on one bill of a company can't be moved to another of its bills. It is refunded.
- **A balance on a company's account**, for money that is for no bill yet, is a later plan. Until then such money is booked first or sent back.
- Supplier bills belong to Parts 14 and 19b.

**Nigerian tax rules, looked up on 1 January 2027**

| Rule | Source | How sure |
|---|---|---|
| VAT is 7.5% | Nigeria Tax Act 2025, in force since 1 January 2026; the rate from [an article of 28 May 2026](https://www.legal500.com/intelligence/nigeria/tax/examination-of-the-value-added-tax-provisions-under-the-nigeria-tax-act-2025) | The text of section 147 could not be opened |
| Services without a rate of their own: 2% withheld. Rent and hire: 10% | [Deduction of Tax at Source (Withholding) Regulations 2024](https://assets.kpmg.com/content/dam/kpmg/ng/pdf/2024/10/Deduction%20of%20Tax%20at%20Source%20%28Withholding%29%20Regulations%202024_Gazetted.pdf), S.I. 34 of 2024, gazetted 2 October 2024, in force since 1 January 2025; rates as listed by [PwC, 29 May 2026](https://taxsummaries.pwc.com/nigeria/corporate/withholding-taxes) | The gazette was read, but its table of rates could not be |
| The rate is double for a supplier without a tax number | The same regulations, 3(c) | Read |
| Whoever withholds gives the supplier a receipt | The same regulations, 8(1) | Read. It names the amounts and the month. It does not say that each payment or bill needs one of its own |
| Some customers are appointed to withhold VAT as well | Nigeria Revenue Service, Information Circular 2026/05, 29 June 2026, as told by [KPMG, 7 October 2026](https://kpmg.com/us/en/taxnewsflash/news/2026/10/nigeria-vat-administration-guidance.html) | The circular itself was not read |

**An accountant must confirm:**

1. that a hotel stay is a service at 2%, and whether a hall is hire at 10%;
2. that tax is withheld on the amount before VAT (no source that was read says so), and when small suppliers and payments on the spot are exempt;
3. how VAT that an appointed customer withholds is recorded. The server has no place for it yet, so such a bill stays partly owed;
4. whether the VAT of a debt that is written off can be claimed back. The server does not lower it;
5. that a credit note uses the VAT rate of the original charge, and what it must say;
6. the account codes, and that withheld tax is an asset until the hotel uses it;
7. that a company's money for nights to come may sit in Company accounts, where the server puts it, and not in Advance deposits;
8. that one withholding receipt may cover several bills, and that 10% is a fair limit for one person.

**The stay (Part 8a).** The code is in `modules/frontOffice`, `security`, `housekeeping` and `guests`:

- **Leaving is two steps, as in the front end.** `leaveEarly` takes off the unused nights, sets the new departure and adds the fee; `checkOut` ends the stay, and refuses while unused nights are left (`EARLY`). The fee goes to whoever would have paid for the first unused night. Leaving on the day of arrival from a stay of one night is an ordinary check-out with no fee.
- **Nobody may allow a check-out with debt**, because neither the front end nor the PRD names such a person. Until the guest's own bill is paid, or `billCompany` gives it to a company, the answer is `OWED`. What was paid too much stays on the bill as owed back, until a refund is approved.
- **After check-out** `postCharge` is refused, so nothing is charged by accident. `postLateCharge` is another command, works only then, and adds "after check-out" to the line.
- **A better room at check-in** costs at least that type's own price for each night; a lower one costs at most its price, and needs a reason, which becomes a note. This holds whoever pays, and a company's credit limit is checked for the difference (`OVER_CREDIT_LIMIT`).
- **A move after check-in to a dearer type** costs at least that type's own price from tonight on, and the desk must send the new total (`PRICE_CHANGED`). Otherwise checking in to a cheap room and moving would be a discount without a yes. A cheaper type takes nothing off. A free upgrade is the move, then `changeRate` back to the old price, which needs a manager's yes (7b) unless a manager does it; the guest need not wait.
- **A guest who leaves days late** pays the nights, or the desk gives a reason (4.6, "Guest overstays").
- **No keys before the deposit** that the hotel's terms ask for (`DEPOSIT_DUE`). A walk-in's payment is not checked: the front end lets the desk decide the amount.
- **Who is in a room** is `bookings.room_id` with the status "in house", and a unique index allows one such booking for a room. `room_nights` says which room each night is for, so a guest who has not left keeps the next one out although the nights do not clash.
- **A room can be given when it is clean or inspected** (`room_cleaning`; no row means inspected). Check-out and a move leave the old room dirty. A room with a guest inside can't be closed from tonight on (`GUEST_INSIDE`).
- **The ID** is written down once for each check-in (`guest_ids`). Its number is encrypted (9.3). Screens show the last four figures; `showIdNumber` gives all of it, and the audit log says who asked.
- **Money of the guest on a company's or group's bill** that this stay no longer needs goes back to the guest's own bill when they leave early and at check-out. It counts as needed while that bill has anything of this stay to pay.
- Ordering a late check-out with the booking lets the guest stay until 14:00, and `setLateCheckout` sets any time. What it costs is an ordinary charge.
- **Not built, because nothing reads them yet:** `notices` (Part 21) and `guest_links` (Part 13c).

---

### 5.5 New features: planned, drawings approved

Gideon asked for these, and approved the drawings, on 31 December 2026. Names of screens and the exact words come from the drawings. They are in Parts 18b, 22b and 22c, and the build order stays as it is.

**Settled:** role access, and who approves what, stay with hotel managers only, also after the rest of the setup moves to IT.

**Settled:** how long plates are kept is a setting the hotel picks: 30 days, 90 days, or for ever. Gideon decided this on 31 December 2026. A new hotel starts with 90 days; that value is our choice.

**The gate log (Part 18b)**

| Table | Holds |
|---|---|
| `car_visits` | One row for each visit: id (made by the tablet), plate as typed, plate in capitals without spaces or dashes (for searching), make, colour, kind of visitor, gate card number, time and officer in, time and officer out, added late (yes or no), booking. Each time is kept twice: the tablet's and the server's. |
| `gate_cards` | Number, and whether it is stopped, with when, who and why. IT or a manager sets the range of numbers. "In use" is not stored: it is a visit with this card and no time out. |
| `gate_questions` | Plate, who asked and when, the booking it is about, the answer, who gave it and when, when it went to the supervisor. |
| `security_posts` | The post of each person in Security, such as gate officer or supervisor, with who set it. |

- **At check-in** the desk types the first characters of the plate. The server searches the cars that are inside now and answers at most eight, with plate, make, colour and time in. Choosing one links the visit to the booking.
- **No match** sends a question to the gate, "This car is at the desk and not in the log", which the officer answers in one of three ways: `found` ("It is this car. The plate was typed wrong"), `late` ("It came in and was not written down") or `none` ("No such car came in"). After 10 minutes without an answer, a job passes it to the security supervisor. The question never holds up the check-in.
- **What each post reads.** A post narrows the screens of the Security role; a person with no post counts as a gate officer, unless their level is Supervisor or Manager, which gives them that post. **A gate officer never receives a guest's name, room or bill.** The gate has reads of its own whose declared answer lacks these fields, so the server cannot send them by mistake and the screen has nothing to hide. A question to the gate holds the plate, not the booking or a link to it. The same holds for live events, search results and error details.
- Plates tell where a person was, so they are personal data (9.4). The hotel picks how long they are kept after the visit: 30 days, 90 days, or for ever. It starts at 90. A daily job removes older ones. Keeping personal data for ever may conflict with data protection rules, and the setting says so beside that choice.

**The gate tablet works while the server is away.** This is the **one exception** to "actions stop when the server can't be reached" (8.2). Cars do not wait for a server, and the exception is safe because:

1. **It only adds.** A car came in, or a car went out. Neither uses up something another desk could sell, and neither depends on what others did meanwhile.
2. **Each entry has its own id, made on the tablet.** Sending it twice saves it once, also after 7 days and also after a restore. So these two commands do not use the epoch: a restored server needs the entries again.
3. **Both times are kept.** The tablet's clock says when it happened, and the server's when it arrived. If the clocks differ by more than two minutes, the entry is marked.
4. **What happened is never refused.** If one card was given twice, or a car went out that never came in, the server keeps both and tells the supervisor.

The tablet has a token that can only send gate entries, like a signing tablet (10.5). So entries still arrive if the officer's session ended meanwhile; they name the officer who was signed in when the server was lost.

Offline it may **never**: sign in another person, search bookings or old visits, answer a question, stop or free a card, or change or delete an entry that was sent. A person who takes over offline is written as "not confirmed", and the supervisor confirms them later. It shows how many entries wait. It keeps only cars now inside and entries not yet sent. Opening the page offline needs HTTPS (Part 4a), and Android may clear a browser's storage, so Part 18b tests both on the real tablet.

**Department setup in one place (Part 22b)**

The setup screens of all departments move to IT. The rules follow the front end's pull request 178, which is not merged yet:

- **IT and hotel managers change setup:** tax, locks, printers, sync, the hotel's details, deadlines, who is told of what, gate rules, posts, and every department's setup. The server checks the role, not only the screen. Until Part 22b, the setup commands there are, tax included, are for hotel managers only; IT is then added to all of them at once.
- **Role access and approvers stay with hotel managers alone.** Otherwise IT could give itself more (4.10).
- **A department's manager reads only the setup page of their own department**, and changes nothing on it. Supervisors do not open it, in Maintenance either.
- **Each change is one row in `setting_changes`:** at, by, area, what, before, after. It names the setting with its old and its new value. **The secrets of the lock system are never written, only that they changed.**
- **A manager asks IT for a change** with a row in `setup_asks` (`setupAsks` in the front end): Waiting, then Done or Turned down. Two notices go with it: `setup.asked` to IT, and `setup.answered` to who asked.
- The department `access-security` is named **Security**. The Front Desk role no longer opens it, but keeps guest keys, passcodes and the key log. The screen `properties-settings` is gone.

**Receipt look (Part 22c)**

| Table | Holds |
|---|---|
| `receipt_looks` | The front end's one record, `receiptLook`: style, name, the line under it, whether the logo shows, the logo, the header colour on A4, four on or off switches, and a message to the guest. One look is in use, on 80 mm, 58 mm and A4. A change makes a new version; old ones stay. |
| `files` | The logo: PNG or JPEG, up to 1 MB. The server checks the content, not the name, and saves it again as a new picture. No SVG, which can hold a program. |

IT and hotel managers change it, as with all setup. An issued document notes the style's version, so a copy printed next year looks like the first one. The style never changes what the law requires: the hotel's name, tax number, document number, date, VAT and totals are always there.

**Security's roster and outside guards (Part 19b, a plan only)**

The front end has these screens (PRD G20 and G21; `UI/mock/securityRoster.ts`, `securityLog.ts`, `guardCompany.ts`, `guards.ts`, `payables.ts`). Gideon approved them on 31 December 2026.

| Table | Holds |
|---|---|
| `roster_places` | Where a person in Security stands on a day: main gate, patrol, control room or supervisor. The shift itself is on the shared roster (`roster_days`). How many people each place needs is a setting. |
| `cannot_come` | A guard's own word that they can't work a day, the reason, and how it was settled. |
| `security_log` | One book for every post: when, place, who, the text, and whether the system wrote it. |
| `guard_companies` | Name, contact, phone, NSCDC licence and contract with their last days, and what its guards may do. The name can be put right; another company is a new row. |
| `staff` (more columns) | `guard_company_id`, badge, and whether they are the company's supervisor. |
| `guard_shifts` | One row for each outside guard and shift that has ended: agreed place, and worked, missed or not marked. |
| `guard_months` | The count sent to Finance for a company and a month. `supplier_bills` refers to it. |

What the server enforces, whatever a screen sends:

1. **An outside guard never holds a master key**, and stands only at places that IT opens to outside guards: the gate and the patrol, and the control room if IT says so. Both are checked when a key is signed out or a place is given, and again when IT closes a place while somebody still has that post.
2. **They are in no count of the hotel's staff, and have no leave and no pay.** One function gives "the hotel's own staff", and attendance totals, leave and pay all use it.
3. **The company's supervisor moves only that company's guards**, only while IT allows it, and never their own shifts. They don't say who worked and don't add or stop guards: the hotel's own supervisors do.
4. **When a guard is stopped, their sign-in closes at once**, in the same transaction: sessions, live streams and the gate tablet's officer. A key they still hold stops working. The shift they are on is written down first, because the company is owed for it. When the company changes, all its guards stop together.
5. **A month with an unmarked shift can't be sent**, nor one that is not over, nor one twice. After it is sent, its shifts don't change. Finance can't enter the company's bill before the count is there, and enters one bill for each count.
6. **The security log only adds lines.** The database refuses a change or a removal, as with the audit log. A gate officer reads and writes only the main gate's lines, because others may name a guest or a room. The lines that the system writes at the gate never do.
7. Nobody works a morning straight after a night, and a place goes only to someone whose post opens it.

A job writes down the shifts that ended, also those that ended while the server was off. Another tells Security of a place with nobody on this shift or the next, and a third tells HR and hotel managers 30 days before a licence or contract ends, each once.

---

## 6. API

### 6.1 Conventions

- `POST /v1/commands/<department>.<action>` for everything that changes something. `GET /v1/<department>/<list>` and `GET /v1/<department>/<list>/<id>` for reading.
- **Commands, not "update this record".** "Check out" touches the stay, bill, keys, room, requests and notices. If the screen did this in six calls, a dropped network would leave half a check-out.
- Session cookie: `HttpOnly`, `SameSite=Strict`, and `Secure` whenever the connection is HTTPS. It lasts 16 hours, longer than any shift. The Android app keeps the same cookie, as its network library does by itself.
- **Without HTTPS, only the server computer itself is served.** A request over plain HTTP from any other computer gets `HTTPS_REQUIRED`, whatever a proxy header claims. So before Part 4a nobody can sign in over a readable network, and fault 5 cannot come back: the cookie is `Secure` exactly when it can be.
- A changing request must name one of the server's own addresses in its `Origin` header, or it is refused (`WRONG_ORIGIN`), also when the header is missing. Every browser sends it; the Android app must set it. The server's own addresses are this computer's, plus those in the setting `HMS_ADDRESSES`, which fixes fault 4.
- Additions keep `/v1`. A breaking change adds a new command name and keeps the old one until every Android app has moved.

### 6.2 Main commands

| Department | Commands |
|---|---|
| Sign-in (`people`) | `signIn, signOut, changePassword, useResetCode, makeResetCode` |
| Accounts and access (`people`) | `createUser, removeNewUser, resetPassword, unlockUsername, setRole, setLevel, blockScreen, markLeft, setRoleDepartment, setRoleScreen` |
| Devices and the clock (`it`) | `registerDevice, removeDevice, confirmClock` |
| Setup | `createOwner, setDepartments, finish`. Part 5 adds `setBusinessDate, setRooms` |
| Reservations | `createBooking, changeBooking, cancelBooking, markNoShow, changeDates, changeRate, assignRoom, swapRooms, holdGroup, changeGroup, changeGroupRooms, pickUpGroupRoom, releaseGroup, cancelGroup, addToWaitlist, changeWaitlistEntry, moveOnWaitlist, noteWaitlistCall, removeFromWaitlist, offerRoom, endOffer, bookFromWaitlist` |
| Property | `addRoomType, changeRoomType, setRoomTypePrice, removeRoomType, addRooms, removeRoom, addRatePlan, changeRatePlan, setRatePlanPrice, removeRatePlan, setNightPrices, setNightRules, closeRoom, reopenRoom, setTax` |
| Settings | `setHotelName, setHotelDetails, setBookingPolicy, setExtras, setLaundryPrices` |
| Front Office | `checkIn, walkIn, checkOut, extendStay, leaveEarly, moveRoom, setLateCheckout, addStayNote, handOverShift` |
| Bills | `postCharge, postLateCharge, voidCharge, giveDiscount, moveCharges, billCompany, takePayment (guest, group or company, in one or more parts), askRefund, markRefundPaid, issueInvoice, issueCreditNote` |
| Finance | `closeDay, openAccount, changeAccount, receiveOnAccount (with tax withheld), recordWithheld, takeBackWithheld, creditInvoice, writeOff, setAccountCode, exportJournal, recordSupplierBill, paySupplier` |
| Approvals | `approve, decline, askAgain, setApprovers` |
| Housekeeping | `assignRooms, startCleaning, finishCleaning, inspectRoom, cleanAgain, requestRush, setDoNotDisturb, recordWelfareCheck, askToEnter, enterInDanger, goIn, recordEntry, cancelEntry, reviewEntry` (Part 13a); `logFoundItem, moveFoundItem, returnFoundItem, sendFoundItem, throwAwayFoundItem, setFoundItemValue, confirmFoundItem, declineFoundItem` (Part 13b) |
| Guests | `addGuest, updateGuest, addGuestNote, mergeGuests, showIdNumber, bookPickup`; `addRequest` (also a wake-up or laundry)`, takeRequest, finishRequest, noteNoAnswer, dropRequest` (Part 13b); `issueGuestLink, endGuestLink` (Part 13c) |
| Maintenance | `reportFault, turnDownFault, createJob, assignJob, acceptJob, startJob, holdJob, resumeJob, completeJob, verifyJob, closeJob, cancelJob, takeParts, returnParts, recordPurchase, saveChecklist, completePpm, openPermit, closePermit, reportIncident, closeIncident, logVendorCall` |
| Power | `recordDip, receiveDiesel, witnessDelivery, drawFuel, saveGenerator, startGenerator, stopGenerator, readMeter, recordOutage, reconcileMonth` |
| Stores | `receiveStock, transferStock, adjustStock, requestStock, issueRequest, turnDownRequest, startCount, recordCount, postCount, raiseOrder, receiveOrder, setKeepers` |
| Restaurant | `openOrder, addLine, changeQuantity, removeLine, sendToKitchen, moveTicket, voidLine, compLine, compBill, payOrder, chargeToRoom, bookTable, seatBooking` |
| Fleet | `requestVehicle, decideRequest, startTrip, endTrip, issueFuel, saveLicence, reportVehicleFault` |
| People | `clockIn, clockOut, requestLeave, decideLeave, publishRoster, proposeShift, decideShift, handOver, takeOver` |
| Security | `showCode, issueKeys, addCard, reportLostCard, replaceCode, cancelKey, askUnlock, decideUnlock, clearAlarm, signOutStaffKey, returnStaffKey` |
| Signature | `setDeskSigning, makePairCode, pairTablet, unpairTablet, askToSign, cancelSigning, reportShown, submitSignature, signOnScreen, showCard`, and for the pad `confirmRead` (Part 10c) |

The full list is one command for each writing function in `UI/mock/*.ts`. Each part in section 12 finishes its department's list.

### 6.3 Live events

- `GET /v1/live` is a stream. Each event: `{ epoch, seq, topic, record, id, version, at }`.
- **An event says what changed, not the content.** The screen reads the record through the normal, access-checked route. Topics are also filtered: a person gets events only for lists they may open.
- Events are written in the command's transaction. Each has an id, `<epoch>:<seq>`. A screen that reconnects sends the last id in the `Last-Event-ID` header, as browsers do by themselves, and gets what it missed. Events are kept for 48 hours. An older screen, one from another epoch, or a new one gets a `reload` message first and loads everything. A screen opens the stream **before** it loads its lists, so no change falls between the two. The epoch it sends with commands also comes from here.
- An `access` message tells one person's screens that what they may open has changed. They read `people/me` again. It also comes first on every stream that is opened again, because access may have changed meanwhile.
- One person has at most ten streams at once. The next one is refused with `TOO_MANY_STREAMS`.
- A `heartbeat` message goes out every 15 seconds. (It is a real message, because a page cannot see the comments that such streams usually use.) At each one the server also checks that the person is still signed in. After 35 seconds without one, the screen shows "Local Server Unreachable", using the front end's `netState` (`UI/suite/live.ts`).
- Browsers limit open connections to one address over HTTP/1.1, so one tab holds the stream and shares it with the others.
- `GET /v1/live/tablet` is the same stream for a signing tablet (10.5). It hears only the events of its own desk, and ends at once when the tablet is unpaired.
- The Android app uses the same stream while open. A notice to a closed phone needs a cloud push and so the internet. A task is therefore always in the app's list, never only in a push message.

---

## 7. Sync and many branches

### 7.1 What goes up

Each command writes `outbox` rows in its own transaction: `{ epoch, seq, record_type, record_id, version, op, data, at }`. A job sends them in order, up to 500 at a time. Within one epoch, central stores a row if its version is newer, answers with the highest `seq` saved, and the hotel clears up to there. Sending twice is harmless.

**After a restore, versions and `seq` go back in time**, so "newer wins" would quietly keep the wrong record. (The reviewer proved this with a simulation of draft 1.) A new epoch prevents it:

1. The restore gives the database a new `epoch`. If someone copies an old database file by hand, the server notices at start-up. After every commit it notes the epoch and the number and hash of the last audit line in a small file beside the database, `last-saved.mark`. If the database does not hold exactly that line, or the file is missing or damaged, the server treats it as a restore. The audit line is used and not `seq`, because every command writes one, and its hash also shows a copy that went its own way. **Backups must leave this file out.** What it cannot catch is an older copy of the whole folder, mark included; central catches that when the hotel next sends. The mark is also not forced to the disk, so a power cut may leave it a few seconds old; an older copy put back before the next start could then go unnoticed. Central keeps the hash of each row by `seq`. A repeated `seq` with the same content is accepted and answered as already saved. A repeated `seq` with different content means the database went back in time, and central refuses it, which forces a new epoch.
2. The first message says "new epoch, continues from old epoch at seq N". Central freezes the old epoch. The table `epochs` keeps N. The rows still waiting in the outbox are removed, because step 3 sends everything.
3. The hotel sends **all** its current records under the new epoch. Central builds the new picture beside the old one and switches when it is complete. Reports use the old one until then.
4. Records central had and the hotel does not are not deleted. They are listed at both ends as **"Lost with the disk"**, payments first, for a manager to enter again or dismiss. Central never writes them into the hotel by itself; the hotel stays the only writer.

**Sent as readable records:** bookings, room nights, bills, payments, day closes, stock, jobs, staff names and posts, settings, health.
**Not sent as records:** passwords, session tokens, door codes, guest ID numbers, signatures, private links and message text. Guests' names go only if the organisation turns on "guest details at head office".
**The encrypted cloud backup is a full copy and contains all of these.** Section 8.4 says who can open it.

The old server sends only a few daily totals (`LS/services/sync.ts:48-100`), and central keeps revenue as decimals.

### 7.2 What comes down

The licence, plan and modules, the platform's announcements, update offers, and the organisation's shared lists (such as a company account used by every branch). The hotel asks for them; central never connects in. Each document is signed by central, and the hotel checks the signature.

### 7.3 Conflict rule

**Every kind of record has one writer.** The hotel writes hotel records. Central writes licences, plans and shared lists. So there is nothing to merge. If head office wants to change a rate at a branch, it reaches the branch's server through the VPN and signs in there. Sending such changes through central is possible later as a request the hotel server carries out as a normal command.

Bookings between branches: head office can see each branch's free rooms with the time of the last sync, but only the branch can sell them.

### 7.4 Security

- At setup, the hotel server makes its own key pair and joins with a one-time code from the platform portal. Every sync message is signed with that key. The old server uses one fixed shared key.
- HTTPS only. Central can cut off one hotel without touching the others.
- Central's tables carry `hotel_id`, and PostgreSQL row-level security means that a forgotten filter returns nothing rather than another hotel's data.

### 7.5 Licence while offline

A signed licence is valid for a period past its last check. When it runs out, the hotel sees notices. **Check-in, check-out, bills and the night audit never stop because of a licence.** Only a suspension signed by the platform can turn off extra modules. A hotel must not be unable to let guests out because its internet failed.

---

## 8. When things fail

### 8.1 Internet down

Nothing changes at the desks. The top bar says "Offline — Working Locally". Outbox, lock, cloud backup and e-invoice jobs wait and try again, slower each time, up to every 15 minutes.

### 8.2 A desk or tablet loses the server

- The screen keeps what it shows, marks it as old, and **turns off every action**. It does not save actions for later: a check-in kept on one desk could sell a room another desk has sold.
- **One exception, planned for Part 18b:** the gate tablet goes on writing down cars, because that only adds (5.5).
- A form half filled in stays on that desk.
- If the network drops while a command is on its way, the client sends it again with the same key when the server is back.
- The Android app may later save a small set of harmless actions, such as "I finished this room".
- The installer prints an emergency sheet: arrivals, guests in house, room status and balances. The server refreshes it as a PDF on the front desk PC every 30 minutes, for a night with no server.

### 8.3 Power cut

- `synchronous=FULL`: what the screen called done is on the disk.
- After a cut, SQLite recovers by itself. The server then runs a quick check, continues waiting jobs, and records the outage.
- Needed in the hotel: a UPS for the server PC, the network switch and the router, and a PC set to start when power returns. The UPS signal should shut Windows down in good time.
- A disk that lies about having saved defeats any database. The installer runs a disk test and records the model.

### 8.4 Disk damage, backups and restoring

- **Every 15 minutes**: a full online backup, encrypted, to a folder the hotel picks on a second disk. **Every hour**: a copy to central, if online (Part 23).
- Kept: the newest 96, which is 24 hours of quarter-hours, then the last one of each of 30 days and of each of 12 months. Only days with a backup count, so a hotel that was shut for a season, or had a wrong clock, does not lose its old ones at once. Old ones go only after a new good one, and never the one just made. Backups with a later date, from a wrong clock or a time that was lost, count apart, so they push out nothing. Files of another hotel, and files in a folder used before, are never touched.
- A backup counts only after the server has opened it, run the integrity check and compared the day's journal, what is owed, and the last line of the audit log. Until then it has another name.
- **Problems are seen.** `it.backups` tells IT and managers the first thing to put right: no code, no folder, folder missing or closed, disk full, server disk full, check failed, late, or on the same disk as the records. Each backup is also a live event. A backup on the same disk is made, but the warning stays. When a disk is unplugged and its name leads to an empty folder on the server's own disk, the same warning appears. Two parts of one disk look like two disks; the server can't see that.
- **Who can open it.** Each hotel has its own random backup key, kept in the database, sealed with `hotel.key`. Each backup carries that key behind the hotel's **rescue code**, and `hotel.key` behind the backup key. So the file and the code are enough. Part 23 adds a second lock with a platform key. The platform's unlocking key is **kept offline** (two USB sticks in two safes), never on the central server, so a break-in at central opens no hotel. Opening a hotel's backup is a deliberate act, named in the data agreement and logged.
- **The rescue code.** The owner makes it with their password, and it is shown once. **It is used only after the owner typed it back from the paper.** Until then backups go on with the code before it, so a code that got lost on the way harms nothing. Without any code, no backup is made. **A backup opens only with the code that was in use when it was made.** A new code brings a new backup key, because someone with an old code and an old backup could otherwise open every later one. So the old papers are kept, each with its date, as long as the older backups are. Each backup names the date of its paper, readable without the code. If a stranger saw an old code, the backups of its time are removed.
- **Worst case.** If the main disk dies: 15 minutes. If the PC is stolen with both disks: an hour when online. Anything that reached central later than the backup is listed as "Lost with the disk".

**The file** starts with readable text: the hotel's name, the time, the version and the lock. Then comes the database in pieces of 1 MB, encrypted with AES-256-GCM. The key of each file is made from the backup key and the text at its start, and each piece knows its place and whether it is the last. So a file that was cut, changed, or put together from two backups does not open. An older backup under a newer name does open, and shows its own time.

**Restoring, step by step**

1. Install on any PC, and choose "Restore this hotel" **at that PC itself**. The server refuses it from any other computer, and once it holds a hotel. A backup on the network has to be copied here first. Give the backup, the rescue code and a name, which is written down.
2. The server builds the whole hotel in a folder of its own, also bringing an older version up to date, and then puts it in place. If the power goes, the next start finds no hotel or the whole one, and removes what was left half done. If another program holds the files for more than five seconds, the server stays empty and says so. A backup from a newer version is refused until that version is installed.
3. It makes a new epoch, ends all sessions, tablet pairings and open signing requests, and shows "Restored to 14:45".
4. **No number is given out twice.** After every restore, and also after someone puts back a database file by hand, all new numbers get four letters in front: `RCT-K7QX-00413`, `INV-K7QX-00101`, `BK-K7QX-2802`. Nobody has to know the last number on paper. The count goes on. The letters are drawn by lot and not counted up from B, because a second restore from the same old file can't know that the first one took B. Another bill on an old booking gets them too: `FO-2801-K7QX-2`. The table `number_series` keeps the letters, the last receipt and invoice known of the series before, and the reason, for the auditor.
5. Every desk reloads. A payment that was on its way shows "The hotel was restored to 14:45. Check whether this ₦50,000 is on the bill" and is not sent again by itself.
6. When more than a day has passed since the backup, the server is not sure of the time (4.4), and a manager confirms it.
7. Security gets a list of door codes issued after the backup, as far as TTLock can list them when online (Part 18).

Tested in Parts 11 and 23: restore from an old backup, carry on working, then sync.

### 8.5 Doors with no internet

This is the answer to the PRD's open question 1. **Check-in never waits for a lock.** It commits, then a job tells the lock system. The desk sees each key as "Working", "Waiting for the internet" or "Failed".

**How keys work (Part 8a).** `door_keys` has one row for each card or code, with the time it ends and what the lock knows of it. The job `tellLock` looks at the row, not at what it was asked, and goes on until the lock confirms; there is no table of lock jobs beside the ordinary queue. So a late try can't bring an ended key back, and the database refuses that too. A code has six figures from the computer's secure random source, is different from every code that may still open that door, and is encrypted until the lock has confirmed its end; then it is deleted. Reading one is a command, `showCode`, which the audit log keeps. Until posts exist (Part 18b), only who has a Front Office stay screen, and managers, may use it: Security sees that a guest has a code, not the code. Nothing about keys goes to central. Check-out and a move end the keys at once. Every key also has an end time that the lock itself knows, the check-out time on the day of departure, so a door that can't be reached does not stay open. **For Part 18:** a lock that gets an order after we gave up waiting may do it late, and the end time is then the only limit. Until Part 18 the lock is a pretend one, in memory.

What the TTLock documents say:

- A code made by TTLock's service (`keyboardPwd/get`) must be [used within 24 hours of its start](https://euopen.ttlock.com/doc/api/v3/keyboardPwd/get), or 6 hours for a one-time code. A TTLock seller says such codes [need no gateway or Bluetooth to be created](https://help.33lock.com/passcode-types). But the request itself goes to TTLock's cloud.
- A code you choose yourself must reach the lock [by phone Bluetooth or a gateway](https://euopen.ttlock.com/doc/api/v3/keyboardPwd/add).

So there are four steps, in this order:

1. **Online:** the normal way. A code or card valid until check-out time.
2. **Prepared codes.** While online, the server fetches codes ahead, encrypted. For each arrival with a room in the next 7 days: one code with the right dates. For each sellable room: **a one-night code for each of the next 7 nights**, renewed daily. If the internet drops, the desk gives the prepared code, and a walk-in for three nights gets three. IT is warned when fewer than 3 nights are left. The number of nights is a setting. **Unverified:** that the service accepts start dates this far ahead and that a lock holds this many codes.
3. **Cards from the USB encoder.** TTLock's hotel software writes cards from an encoder on the desk PC. **Unverified:** whether it does so with no internet, and whether another program may drive the encoder. I found no public document for either. Ask the lock supplier, and test with a real lock and encoder.
4. **The metal master key,** signed out in the staff key record.

**The limit to know:** when the internet is down, a code already given cannot be cancelled. Codes therefore always end at check-out time, and a guest who leaves early while offline shows on Security's list until the lock confirms.

### 8.6 Updates

**First version: a person runs the new installer**, downloaded or on a USB stick, in a quiet hour. It checks its own signature, stops the server, takes a backup, installs beside the old version, runs migrations and checks health. If the check fails, it puts back the old version and backup. Nothing is lost, because nobody could write in between.

Automatic updating is a second program that can also fail, so it waits until the first hotel has run for a while.

---

## 9. Security

### 9.1 Threats on a hotel network, and the answer to each

| Threat | Answer |
|---|---|
| A guest on the Wi-Fi reaches the server | Staff and guest networks must be separate (installer checklist). The server also checks every request itself; being on the network gives nothing. |
| Someone reads passwords off the network | HTTPS on the LAN (9.2). |
| Staff share or guess passwords | Argon2id, no common passwords, five tries, sessions tied to a device: a session cookie copied from a registered device works nowhere else. A list of open sessions per person comes with the Devices screen (Part 22). |
| Someone locks out a colleague on purpose | **A change from the front end,** which locks the username everywhere (`UI/mock/accounts.ts:46`). Here five wrong tries lock the username **on that device** for 15 minutes. A device is a browser IT has registered while sitting at it (`it.registerDevice`); it holds a token for 400 days, the longest browsers allow. All browsers without one share a single count per username, so clearing cookies gains nothing. Across devices, tries get slower: a second more for each recent failure above five, up to ten. A try is counted before the password is checked, so fifty at once are still five. The current password asked for when changing it, and the reset code, count too. The old server explains why a full lockout is worse (`LS/lib/loginThrottle.ts:1-20`). |
| Finding out who has an account | An unknown username gets the same answer as a wrong password, after the same hashing. What was typed is not kept: only a code made from it. |
| A walk-up desk left open | Lock after an idle time set per role; the password opens it again. (Part 4c: only the screen knows whether someone is using it.) |
| Another website sends requests | Same-site cookie and origin check. |
| A stolen server PC | BitLocker is on the installer checklist. ID numbers and door codes are encrypted again inside the database. The certificate authority's key is not on it in the open. |
| A dishonest insider | Nobody approves their own request; entries cannot be edited; the audit log is chained, and its last hash is held at central. |
| Ransomware | Cloud backups the hotel's own key can add to but not delete. |
| A false update | Updates and licences are signed; the public key is built into the server. |

### 9.2 HTTPS on the LAN

**Decision: each hotel has its own small certificate authority.** The installer makes it. Each desk trusts it once, through a small "Connect this computer" program. Chrome on Windows [trusts certificates installed on the computer](https://chromium.googlesource.com/chromium/src/+/main/net/data/ssl/chrome_root_store/faq.md).

Every desk will trust this authority, so its key must be hard to misuse:

- **Limited.** It may vouch only for this hotel's server name and address (name constraints). **Unverified** in Chrome; tested in Part 4a.
- **Not left lying about.** Its key is locked with the hotel's rescue code (8.4), which Part 4a creates, and no open copy stays on the server. A thief gets a server certificate, not the power to make others.
- **Lifetimes.** Authority 10 years, server certificate 2 years. IT is warned 90 and 30 days before the end. Renewing takes the rescue code and touches no desk.
- **A name, not an address.** Desks use the server's local name. "Connect this computer" writes it into the PC, and the hotel's router answers it for tablets. If the server's address changes, the certificate still fits; only the router entry and the desks' entry change, and the connect program can redo that.
- **A wrong clock makes any certificate invalid.** The page for setting the clock runs on the server PC itself at `http://localhost`, which needs no certificate.

**Why not a public certificate?** A free one now lasts 90 days, [falling to 64 in February 2027 and 45 in February 2028](https://letsencrypt.org/2025/12/02/from-90-to-45). A hotel with no internet for that long would lose its screens.

HTTPS is not optional: a page on a plain LAN address is [not a "secure context"](https://developer.mozilla.org/docs/Web/Security/Defenses/Secure_Contexts), so the browser turns off service workers and other features.

**Unverified, and the riskiest unknown:** that Chrome on the chosen Android tablet accepts the hotel's certificate once added in Settings. **A one-day trial with a borrowed tablet and a blank page comes first in Part 4a.** If it fails, a small Android app shows the signing page and carries the certificate.

### 9.3 Secrets

The hotel's keys are random files that only the service's Windows account can read, with a copy in every backup, which the rescue code opens (8.4). The rescue code itself is kept nowhere. Trying codes on a stolen backup is made slow with scrypt (N 2^17, r 8), since Node has it built in. It is not the owner's **reset code**, which gets an owner back in after a forgotten password and is replaced after each use. Only the hash of the reset code is kept. An owner who never saw the code, or lost it, makes a new one with their password. They are not tied to the hardware, so changing a network card cannot lock a hotel out. No secret is in the repository or logs.

The first key is `hotel.key`, in the data folder. It encrypts ID numbers and door codes (AES-256-GCM), so a copy of the database alone shows neither. The server makes it at its first start, and the database keeps a mark of which key it is. **If the key is missing or is another one, the server does not start**: a new key would make every saved number unreadable, and nobody would notice. A file that exists is never replaced, also when it is damaged or the database is an older copy. Part 4a puts the certificate authority's key behind the same code, with the same two functions (`rescueCode.ts`); a new code then also has to lock that key again. Until the installer (Part 11a) only the folder's own permissions guard it on Windows.

 TTLock passwords are encrypted in the database.

### 9.4 Guest data and the Nigeria Data Protection Act 2023

I am not a lawyer. A Nigerian lawyer should confirm this table.

| Duty | What the system does |
|---|---|
| The hotel decides why data is kept; the platform processes it for the hotel. A [written agreement is required](https://fpf.org/blog/nigerias-new-data-protection-act-explained/) (section 29). | A standard agreement, which the system cannot provide. It must name the encrypted full backups and who can open them (8.4). |
| Registration. The regulator's [notice](https://ndpc.gov.ng/Files/registration.pdf) covers those handling over 200 people's data in six months, with yearly fees from ₦10,000 to ₦250,000. The 2025 directive's [levels are different](https://www.mondaq.com/nigeria/privacy-protection/1693812/navigating-the-nigeria-data-protection-act-general-application-and-implementation-directive-ndpa-gaid-a-guide-for-businesses), starting at 2,500 people. | A report of how many people's data the hotel holds. **Unverified:** which levels and fees apply today. |
| Impact assessment. The [2025 directive](https://ndpc.gov.ng/wp-content/uploads/2025/07/NDP-ACT-GAID-2025-MARCH-20TH.pdf), article 28, names hospitality services. | A filled-in template for the hotel to finish and file. |
| Tell the regulator of a breach [within 72 hours](https://fpf.org/blog/nigerias-new-data-protection-act-explained/) (section 40). | An incident page: who was affected, when, a draft notice. |
| People may see, correct, take or erase their data. | Export and erase per guest. Erasing blanks the person but keeps the bills. |
| Keep it no longer than needed. | Dates per kind of data, below. |

**Keeping data.** Hotels count as designated businesses under the money laundering law, which is said to require records for [at least five years](https://globallawexperts.com/news/a-guide-on-anti-money-laundering-counter-terrorism-finance-compliance-for-designated-non-financial-businesses-professions-in-nigeria), and police have told hotels in Abuja to [check IDs and keep guest records](https://guardian.ng/news/nigeria/metro/fct-police-order-hotels-service-apartment-operators-to-ensure-guests-identification/). So: ID number, registration card and signature for 5 years after departure; money records for 6 years by default, which the hotel can lengthen; door events 1 year; requests and messages 1 year. The night job deletes what is due and logs that it did. **Erasing and the five-year deletion must include signed cards.** The guest's name, phone and drawing are on the signature's row, and a trigger refuses to change or delete the row of a stay. The part that builds erasure adds the one way past that trigger, and leaves the card's hash, method and times. Deleted rows are written over in the database file (`secure_delete`); older backups keep them until they are replaced. No ID photographs are stored, because no screen asks for one.

### 9.5 Private guest links

Not built yet (Part 13c, switched off until Parts 4a and 23). A link ends in 128 random bits, and only its hash is stored. It shows one stay's own requests and bill, never the room number, door code or ID. It ends at check-out, as today (`UI/mock/guestLinks.ts`), or when the desk ends it. The guest pages use their own port with only those routes, limited to a few requests a second.

The server is on the hotel's network, which brings three limits:

- A guest's phone does not trust the hotel's own certificate, so these pages need a **public** certificate and a real domain name. It is renewed whenever the hotel is online.
- The hotel's router must answer that name with the server's local address. A phone with "Private DNS" on skips the router and will not find it.
- On mobile data the link does not open at all.

So the link always comes with "Join the hotel Wi-Fi first", and the desk can do everything in person. Part 13 tests all three on real phones. If too many phones fail, central can serve a guest page later.

---

## 10. Signature capture

### 10.1 Prices and availability

| Option | Example | Price found | Where |
|---|---|---|---|
| (a) USB pad | Wacom STU-430, 4.5", 320×200, grey | [₦389,801](https://chert.ng/wacom-stu-430-11-4-cm-4-5-grey-stu-430-ch2.html) and [₦444,562](https://chert.ng/catalog/product/view/id/849483) | Online shop, Nigeria |
| | Wacom STU-540, 5", 800×480, colour | [₦641,829](https://chert.ng/wacom-stu-540-12-7-cm-5-black-tft-stu540.html) | Same |
| | Wacom STU-500 | [₦350,000](https://jiji.ng/wuse/computer-accessories/wacom-stu-500-signature-pad-1JCOLVDQfZFXK8bytZqujw9I.html) | Private seller, Abuja |
| | Topaz T-S460 | [$169.99](https://www.newegg.com/black-topaz-siglite-1x5-t-s460/p/N82E16849107007) | United States. I found no Nigerian price. |
| (b) Tablet | Samsung Tab S10 Lite, 10.9", S Pen named in the listing | [₦774,272](https://chert.ng/samsung-galaxy-tab-s10-lite-256-gb-27-7-cm-10-9-8-gb-wi-fi-6-802-11ax-grey-sm-x400nzapeue.html) | Online shop, Nigeria |
| | Samsung Tab S6 Lite, 10.4", S Pen in the box | [₦926,460](https://chert.ng/samsung-galaxy-tab-s6-lite-2024-10-4-wi-fi-sm-p620nzaaeub.html); [₦730,000 to ₦780,000](https://www.jumia.com.ng/professional-tablets/) | Two shops |
| | Samsung Tab A9+, 11", finger only | [₦440,000 to ₦540,000](https://www.jumia.com.ng/professional-tablets/) | Jumia |
| (c) Pen display | Wacom DTU-1141B, 10.1", 1920×1080 | [₦1,161,880](https://chert.ng/wacom-dtu1141b-25-6-cm-10-1-black-dtu1141b.html) | Online shop, Nigeria |

**I could not confirm stock.** The chert.ng pages say "in stock" at the top and "In Stock: N" below. The Jumia prices are from a copy dated October 2026. Phone before buying.

### 10.2 Comparison

| | (a) USB pad | (b) Tablet | (c) Pen display |
|---|---|---|---|
| Can the guest read what they sign? | Only a line or two on a 320×200 screen; a short summary on the STU-540 | **Yes, the whole card,** scrolled, in large letters | Yes |
| Software | Wacom's STU SigCaptX is a Windows program on each desk PC, talking to the browser through [a local port](https://developer-docs.wacom.com/docs/stu-sdk/windows-sdk/sigcaptx/sigcaptx-guide/). Wacom says it needs [no licence](https://developer-support.wacom.com/hc/en-us/articles/25438784350231-How-to-capture-signatures-from-a-web-application). Its newer JavaScript kit needs nothing installed, but is [paid per signature, usually at least 10,000 a year](https://developer-support.wacom.com/hc/en-us/articles/25438784350231-How-to-capture-signatures-from-a-web-application), and drives the pad [only in Chrome-type browsers](https://github.com/Wacom-Developer/signature-sdk-js) over WebHID. Topaz [SigWeb](https://topazsystems.com/sdks/sigweb.html) also installs a program and may show a browser permission prompt. | **A web page.** No driver, licence or maker's kit | Acts as a second Windows screen; uses our page or the paid kit |
| Offline | Yes | Yes, over the hotel Wi-Fi | Yes |
| Setting up | Program and cable per desk | Join Wi-Fi, trust certificate, pair with a code | Driver, cable, second screen |
| Power cuts | Dies with the desk PC unless that has a UPS | **Own battery** | Dies with the desk PC |
| Theft and breakage | **Low resale value, tied to the desk** | Attractive to steal, glass can break: needs a locked stand. Holds no data. | Dear, but tied to the desk |
| Wear | Made for it | Battery ages if always charging; Samsung can [stop at 80%](https://www.samsung.com/levant/support/galaxy-battery/battery-protection-tips/) on newer versions | Made for it |
| Quality of the signature | Best: pressure, steady rate | Good with a pen, fair with a finger | Best |
| Other uses | None | ID details checked by the guest, consents, bill review at check-out, satisfaction survey, bills in the restaurant, delivery and handover signatures; the same tablets suit the later staff app | Few |

### 10.3 Legal strength

- The Evidence Act 2011 as amended accepts that an [electronic or digital signature satisfies a rule requiring a signature](https://thenigerialawyer.com/an-overview-of-the-provisions-of-the-evidence-amendment-act-2023/) (section 93(2)).
- An electronic signature [may be proved in any manner, including by showing that a procedure existed](https://www.legal500.com/intelligence/nigeria/litigation-mediation-arbitration/electronic-and-digital-evidence-admissibility-of-e-signatures-in-nigeria-limits-burdens-and-opportunity) (section 93(3)). **So the record of the steps matters more than the pen.** That record is what 10.6 designs.
- A printout from the system needs [a certificate under section 84(4)](https://www.legal500.com/intelligence/nigeria/litigation-mediation-arbitration/electronic-and-digital-evidence-admissibility-of-e-signatures-in-nigeria-limits-burdens-and-opportunity) that names the device and how the record was made. The system prints one, ready for a responsible person to sign.
- The 2023 amendment sets a stricter test for a [*digital* signature](https://www.templars-law.com/app/uploads/2023/08/Evidence-Amendment-Act-2023-2.pdf): signing data only the signer controls. A drawn signature, on **any** of these devices, is an *electronic* signature and not a digital one. An expensive pad does not change this.
- The Cybercrimes Act 2015, section 17, makes electronic signatures [binding, and the person who disputes one must prove it](https://www.lawglobalhub.com/?p=61364). Its exclusions (wills, family law, court papers and similar) do not include a hotel registration card.

This is my reading of commentaries and not legal advice. I did not read the full text of the Acts.

### 10.4 Decision: each desk chooses

Gideon decided that a hotel may use an Android tablet or buy a signature pad, and may switch. **Both are full, supported choices.** Each desk has one setting, **"Guests sign on"**:

| Choice | Where the guest reads the card | Where the guest signs |
|---|---|---|
| **Tablet** | On the tablet, the whole card | On the tablet |
| **Signature pad** | On the desk's screen, turned to the guest | On the pad |
| **This screen** | On the desk's screen, turned to the guest | On the same screen, by touch or mouse |

- **Paper is always offered**, whatever the setting. The printed card is signed, and "signed on paper" is recorded.
- **IT or a manager can change the setting at any time.** It takes effect at the next request. A request already open ends on the device it started on, or is cancelled. Two desks may use different devices.
- **Old signatures are not affected.** Each one is stored with its frozen card, its strokes and how it was made (10.6), and needs no device to be shown or printed.
- For one guest, the desk may use "this screen" or paper without changing the setting, for example when the tablet is flat or the pad is unplugged.
- A new desk starts on "this screen", which needs no purchase.

**Advice on what to buy first: a tablet.** The reason is the guest. On the common pad they sign a small grey box, and must look at the desk's screen to read the card. On the tablet they read and sign the same thing the server stores. A tablet also needs no maker's software, works through a power cut, and has other uses. It costs more: about ₦774,000 against ₦390,000 to ₦445,000 for the cheapest new Wacom. A pad is the better choice where a tablet would be stolen or the Wi-Fi is poor.

- **Tablet:** a 10 to 11 inch Samsung with an S Pen, in a locked charging stand, battery limit on. To save money, a Tab A9+ and a finger, ₦440,000 to ₦540,000: the record is as strong, but the drawing is rougher.
- **Pad:** a Wacom from the STU series. The STU-540 (₦641,829) has colour and can show a short summary. The STU-430 is cheaper, and is enough for the signature itself. Other makes, such as Topaz, need an adapter of their own and are not supported at first.
- **Buy one first**, and try it at one desk (Part 10) before buying for every desk.

### 10.5 One design for every device

The desk and server know only a **signing request**. Three small adapters fill it: `tablet`, `pad` (Wacom STU) and `thisScreen` (today's `SignaturePad`). The desk says which one when it asks, normally the one of its setting, and the request keeps that choice. Each returns the front end's SVG path in its box of 600×190 (`UI/suite/Signature.tsx`), so printing does not change. Points with time and pressure, which a pad gives, come with Part 10c.

**What differs is where the guest read the card**, and the record must say so. A tablet shows the whole card, so it reports the hash of what it showed. A small pad cannot. **With a pad, the guest always reads the card on the desk's screen:** it is turned to the guest, the desk presses "Guest has read this", and only then does the pad accept a signature. The method on the signature (10.6) therefore also says where the guest read the card.

**What a pad needs on the desk's PC**

1. The pad plugged into USB, and **Wacom's STU SigCaptX program installed**. It is for Windows only. The PC must be on; a pad has no battery.
2. **A browser permission.** Chrome now asks before a page may talk to a program on the same PC, and [this covers WebSockets](https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access), which SigCaptX uses. "Connect this computer" sets the permission by policy on desks with a pad.
3. "Guests sign on" set to "Signature pad", and one test signature. The setting is saved only after the test works.

Nothing is paired: the pad belongs to the PC it is plugged into, and the strokes travel with that desk's own sign-in. If the program or the pad does not answer, the desk says which one, and offers "Sign on this screen" and "Sign on paper". **Unverified** with a real pad: the permission, the licence terms for our use, and whether SigCaptX gives us the raw strokes with times. Part 10c checks these first. If it does not give strokes, Wacom's paid kit is the other way (10.2).

**Pairing, once per tablet**

1. IT or a manager opens Devices, chooses the desk and presses "Pair a tablet". The server shows a QR code and an 8-character code, good for 5 minutes and one use.
2. The tablet opens the server's `/sign` page, and scans or types it.
3. The server gives the tablet a token that can do one job: show and return signing requests for that desk. It cannot open bookings, guests or bills. The token is a cookie that no script can read, like the one that registers a desk, so the answer to the code holds only the names of the desk and the hotel. Ten wrong codes in a minute, from all devices together, stop the trying until the minute is over.
4. The tablet may report its battery. The field is optional, because not every browser tells it; without it the desk shows nothing about the battery.
   Pairing also signs out whoever was signed in on that browser, so that a guest never holds a tablet that opens staff screens. Each pairing gets a name, "Front desk 1 tablet", and after that "Front desk 1 tablet 2", because the one before keeps its name on the signatures it took.
5. The tablet shows the hotel's name and "Desk 1". Android's screen pinning keeps guests on the page.

```mermaid
sequenceDiagram
  participant D as Desk screen
  participant S as Hotel server
  participant T as Tablet
  participant G as Guest
  D->>S: signature.askToSign(booking or walk-in draft, room, rate, device)
  S->>S: Build the card, freeze it, hash it (SHA-256)
  S-->>D: request id, "Waiting for the guest"
  S-->>T: live event: new request
  T->>S: read the request (its own token)
  S-->>T: frozen card + hash
  T->>S: shown
  S-->>D: "The guest is reading"
  G->>T: reads, signs, presses "I agree"
  T->>S: submitSignature(strokes, hash shown, times)
  S->>S: Open? Same tablet? Same hash? Enough strokes?
  S->>S: Save the signature and audit line, in one transaction
  S-->>T: "Thank you", then the page clears
  S-->>D: live event: signed, with drawing
  D->>S: frontOffice.checkIn(..., signatureId)
  S->>S: Does the card still match the room, rate and nights?
  S-->>D: checked in
```

- **Walk-ins.** A walk-in has no booking until the last button (`UI/suite/WalkInPage.tsx:72`), so `askToSign` takes the details typed so far, with the extras, and has no booking id. The price must be the exact one, and the details are kept only on the frozen card. The signature is the draft: `walkIn` sends its id, and the server checks that the card matches the booking it makes. A signature that no check-in used is deleted after a day. The walk-in page has no signature step today; the front end adds one.
- One open request per desk. A second desk cannot take it over.
- A request ends after 10 minutes, when the desk cancels, or when it is signed. The tablet then clears, so the next guest never sees the last one's details.
- If the tablet has not been heard from for 35 seconds, the desk says so and offers "Sign on this screen" and "Sign on paper". **A tablet or a pad can never stop a check-in.**
- If the tablet drops off the Wi-Fi, it keeps the strokes in memory and sends them again with the same key.

**What the screens that are built expect.** `UI/mock/signLink.ts` holds every message between a desk and its device, and `signing.ts` the desk's rules. `openLink` in the first is what our live events replace; nothing else on the tablet's page changes. The server gives:

| Message | When, and what the server makes sure of |
|---|---|
| **Pair code** | For one desk, by IT or a manager. A new code ends the last. A wrong, used or late one is refused with the reason (`refused`). |
| **Token** | The answer to the code (`paired`, with the desk's and the hotel's name), as a cookie. Pairing the desk again, or marking the tablet lost or retired on the Devices list, ends the old token: the old tablet hears `unpaired`, and a card open on it is cancelled. |
| To the tablet: `ask` | A live event tells it to read `signature/tablet`. The answer is the open card: request id, the frozen text and its hash. A pad gets no card, since its guest reads on the desk's screen. |
| To the tablet: `clear`, `saved`, `unpaired` | The same read answers that there is no card; `submitSignature` was answered; the stream ends, and every request is refused with `NOT_PAIRED`. |
| From the tablet: `here` | It is on, which card it shows, and the battery if known. It is the same read, sent again at each heartbeat, so the tablet always gets the card it should show, or none. This one read writes: when the tablet was last seen. As a command it would fill the audit log. |
| From the tablet: `shown`, `signed` | `reportShown`: the guest has the card. `submitSignature`: the guest agreed, with the drawing and the hash of the card that was shown. |

- **A request** has an id, the desk, the device and the frozen card. It is `sent`, then `reading`, then `signed`. The desk can cancel it until it is signed, a new one takes its place, and it ends by itself after 10 minutes. There is one for each desk; the front end has one in all, because it runs in one browser.
- **`signed` is safe to receive twice.** The tablet sends it until it hears `saved`. The request's id is the key: the second time changes nothing and gets the same answer, also when the desk has finished with the request. The id stays on the saved signature (`signatures.request_id`, unique). A signature on the desk's own screen has a request too, so that the card is frozen before the guest reads it; only paper has none.
- **Which desk a computer is** comes from its registration (`devices`); the front end takes the first desk until then. A computer that is not registered can use its own screen and paper. "Guests sign on" is a setting of that desk. "Tablet" needs a paired tablet, and "signature pad" a test signature first. If the tablet is lost or retired, the desk falls back to its own screen.
- **The drawing** is one SVG path in a box of 600 by 190, with at least four different points, and the server checks that it is nothing else: only `M` and `L` with whole numbers, up to 60,000 characters. A point outside the box, where a finger slipped off, is put on its edge.
- **The card shows only the last four figures of the ID number** (none of a number shorter than eight). The whole number stays in the guest's record. Nobody needs it on the paper or the tablet, and a card may lie on a desk. **This is our choice and Gideon may change it**; one line in `frontOffice/card.ts` decides it. The card still holds the guest's details, so the server keeps it encrypted, like the number itself (9.3). It also holds a random text, because the hash is not secret, and without it the card's content could be found by guessing. Reading a signed card again is a command, `showCard`, so that the audit log says who looked.
- The real link to a Wacom pad stays in Part 10c.

### 10.6 The evidence record

**A fault to fix first.** Today the registration card is built again from live records whenever it is printed (`UI/mock/papers.ts:116`). If the rate or terms change, the old signature then appears under words the guest never saw. It also shows "Paid so far" and "Left to pay", but the guest signs at step 4 and pays at step 5.

**Decision.** The card is frozen when the guest is asked to sign, and every later print uses the frozen copy. The signed part holds the guest's details, room, nights, nightly rate, agreed total, the time to leave (later when a late check-out was ordered) and terms. Payments print below it, marked as added after signing.

**Where it is.** On the signature's own row: the exact text as sent, encrypted, and its SHA-256 hash. The text holds the template version and the terms. There is no separate table of documents, because a card belongs to one signature. The database itself refuses to change a signature, and to delete one that belongs to a stay. What the guest signs on paper is frozen at check-in.

| Field of `signatures` | Meaning |
|---|---|
| Who | Guest's name as typed and the ID seen, on the card; the staff member who asked |
| What | The card and its hash. The screen sends the hash of the card it showed, and another one is refused. |
| When | Asked, shown (empty if the tablet did not say), received (server clock) |
| Where | Desk and tablet by name, method ("tablet", "pad", "this screen" or "paper"); from Part 10c the pad model |
| The mark | The SVG path; from Part 10c also a pad's strokes. **Empty when the guest signs the printed card**: method "paper", the time, and who took it. |
| Consent | The button's words, "I agree and sign", belong to the card's template version |

The network address and browser version are not kept: in the hotel's own network they prove nothing that the desk and the tablet do not.

The hashes of the card and the drawing go into the chained audit log, whose last hash goes to central each night. That is the proof that it was not changed later.

If the room, rate, nights or terms change before check-in ends, the server answers `SIGNATURE_STALE` and the guest signs again. The same goes for the guest's name, phone and ID, the number of people, and the hotel's terms, since they are on the card. A change after check-in leaves the old card alone; `showCard` gives the room, departure, time to leave and price as they are now, to print below it. The price is that of everything charged to the stay, so a dinner shows there too. The booking itself says how the guest signed, so the desk knows when to look for a paper. The strokes are kept for proof only. The system never uses them to recognise a person, which could make them biometric data under the Act.

---

## 11. Moving the front end to the server

### 11.1 The problem in numbers

At PR 173 there are about 154 `.tsx` files, and 93 of them import from the mock folder. Screens read plain lists (`STAYS`, `ARRIVALS`) and call functions that answer at once. Each action is called from few places: `checkIn` 3, `checkOut` 2, `addBooking` 2, `moveStay` 1, `takePayment` 7. No component uses `React.memo`. (Counted with grep; approximate.)

**Reading can mostly stay as it is. The calls that change something need editing.** But three habits in today's records must change first, because a server cannot work with them:

| Today | Problem | First change |
|---|---|---|
| Bill lines are named by position: `voidCharge(stayId, line)`, `moveCharges(stayId, lines)` (`UI/mock/frontOffice.ts:332,338`) | A line saying "× 3 nights" has several entries behind it, and positions move when another desk posts. | Every line gets an id. A grouped line carries the ids of its nights. |
| People are looked up by name (`UI/mock/staff.ts:56`) | Two people called the same are mixed up. | Records store the staff id. The name is only shown. |
| Dates are "24 Jun", with no year (`UI/mock/frontOffice.ts:19`) | December bookings into January, and old records. | Records store `2026-06-24`. The screen formats it. |

**A saved approval has the same fault.** A void waiting for a manager stores the line's position (`UI/mock/hotel.ts:189,240`, kept by `UI/mock/approvals.ts`). It must store the line id, or the manager may void another line.

This is the front end thread's first task (Part 4b), in try-out mode with all its tests. **The three changes are made together, once,** because raising `SHAPE` in `UI/saved.ts` drops what people have saved in their browsers.

### 11.2 The method

**Reading: keep the lists, fill them from the server.** `saved.ts` already names every record holder (`keep()`) and can refill lists in place (`hangPicture`). In server mode the client does the same with server data:

1. After sign-in, load the live part of the connected departments: guests in house, arrivals, bookings for the tape chart's dates, rooms, open orders and jobs. Only what this person may see. An `access` event drops what they may see no longer.
2. Turn each server record into the screen's shape: kobo to naira, dates, status to list. A bill is more work: entries and planned nights are grouped into the lines a guest reads.
3. On a live event, read the changed record and refill it.
4. Tell the app to draw again: one counter in the shell with `useSyncExternalStore`.

History (closed days, old bookings, audit log) is not loaded whole. Those screens ask for pages.

**Changing: functions become async, one department at a time.** Every screen action goes through one hook:

```ts
const { run, busy, problem } = useAction();
const done = await run(() => checkIn(input)); // undefined if refused; problem has the sentence
```

`useAction` disables the button while busy, shows "Saving" after 300 ms, shows refusals beside the action as today, and looks after the idempotency key (section 4.8). Nothing changes on screen before the server agrees. A check-in shown that did not happen is worse than a short wait.

Only the departments of a part are converted in that part. The rest stay as they are, so the front end thread can keep working on them. When Nexura-UI moves (Part 4c), and at the start of each later part, the two threads agree a short freeze and name the files in it.

**Two modes, never mixed.**

- **Try-out:** today's browser records, every department. Used for demos and design.
- **Server:** only connected departments are in the sidebar. Others are hidden, not shown with sample data.

A check-in touches rooms, keys, bills and notices. If Front Office used the server while Housekeeping used the browser, the two would disagree at once.

**Why there is no broken period:** an action first becomes async while still calling the mock files, and today's tests still pass. Then it gets a server version beside the mock one. The same list of scenarios runs against both, so they must agree. Where the server differs on purpose (kobo, counts below zero, the hotel day), the mock is changed to match in the same part.

### 11.3 Worked example: check-in

**Today** (`UI/suite/CheckInPage.tsx:90-104`), "Finish" makes four kinds of call: `roomFree`, `setBookingDetails`, `addArrivalNote`, `checkIn`. In between, another desk could act.

**Step 1, front end, still on mock data.** The four become one action with one input:

```ts
// apps/web/src/app/actions/frontOffice.ts
export const checkIn: Action<CheckInInput, CheckInResult> = pick({
  tryOut: async i => {              // today's calls, moved here unchanged
    if (!roomFree(i.room, BUSINESS_DATE, i.nights, i.bookingId))
      return refuse("ROOM_TAKEN", `Room ${i.room} was just taken`);
    setBookingDetails(i.bookingId, i.details); i.notes.forEach(n => addArrivalNote(i.bookingId, n));
    const stay = mockCheckIn(i.bookingId, i.room, i.rate, i.payment, i.by, i.keys);
    return stay ? ok({ stayId: stay.id }) : refuse("ROOM_TAKEN", `Room ${i.room} can't be given now`);
  },
  server: i => client.frontOffice.checkIn(toServer(i)),
});
```

**Step 2, the screen.** Only `finish` changes:

```ts
const finish = async () => {
  if (!a || !room) return;
  const done = await run(() => checkIn(inputFrom(a, room, guest, pay, key, signature)));
  if (!done) { if (problem.current?.code === "ROOM_TAKEN") { setRoomId(""); setStep(3); } return; }
  setDoneId(done.stayId); papersFor(...arrivalPapers(done.stayId, !!paid));
};
```

The finished page finds the stay by its id in `STAYS`, so `run` waits until the new record has been filled in before it returns.

**Step 3, the server command,** in one transaction:

1. The booking's arrival is the working day or earlier (4.4), its version matches, and it is not already in house.
2. The room is empty, not closed, and clean. The unique index and type count agree for every night.
3. The ID is present and not expired. The signature matches this room, rate and nights, or "on paper" is chosen.
4. **The rate is worked out on the server** from the booking or the room's own price. If the desk asks for another, an approved rate override must exist.
5. Update the guest and booking; give the `room_nights` rows the room; post extras; record the payment and receipt on the folio that opened with the booking, deposit included.
6. Mark the room occupied; create keys as "waiting"; add a lock job and a guest link; add notices, audit and outbox.
7. Commit and answer. Other desks see the room change within a second.

**What the desk sees when it goes wrong**

| Case | Result |
|---|---|
| Another desk took the room | "Room 205 was just taken. Choose another room." Step 3 opens. ID and other details stay. |
| Wi-Fi drops after pressing Finish | "Saving", then "Trying again". The same key is sent; the guest is checked in once. |
| The page is reloaded while waiting | The saved key asks for the answer, and the finished page opens. |
| Server is off | "The hotel server can't be reached." Finish is disabled, the form is kept. |
| TTLock is down | Check-in finishes. The key panel shows the prepared code, or "Waiting for the internet". |

### 11.4 Order of departments

Sign-in and property → Front Office, Reservations and Housekeeping's room board together → signature → Finance → guest requests → Stores → Restaurant → Maintenance → Fleet, People, Security, Messages → IT and reports. Each later one depends on those before it.

---

## 12. Build order

**No hotel uses this server with real guests yet.** Since Part 8b a wrong clock no longer releases rooms or charges anyone (4.4). These things are still missing, and each of them must be there first:

| Missing | Why it matters | Comes with |
|---|---|---|
| HTTPS | Without it the server answers only the computer it runs on | Part 4a |
| The front end | Today's screens still keep their records in the browser | Parts 4 and 9 |
| Backup and restore | If the disk of the server PC fails, everything is lost | Part 11b |
| The Windows installer and the plug-pull test | Nobody has shown on a real hotel PC that a power cut loses nothing | Part 11a |
| A real door lock | The server makes keys and codes, and a pretend lock says yes | Part 18. Until then a hotel would make its cards in the lock's own program |

Part 1 goes first; it depends on nothing else.

Each letter is one pull request, and in Parts 13 to 25 the server and front end sides are separate ones. That makes about 50, not 26. **S** is the server thread, **F** the front end thread. Every part must pass type check, all tests, CI on Windows and Linux, and its rows in Appendix B.

| Part | Who | What | Done when |
|---|---|---|---|
| **1. Ground** | S | pnpm workspace, `@hms/contract` with money and brand, `apps/server` with settings, SQLite, migration runner, transactions, errors, logs, `/v1/health`; Node 26 in CI | The server starts on Windows and Linux from an empty folder. **`synchronous` reads 2 on every connection, after writing and after reopening.** The name check passes. Killing the process during writes leaves a sound database. (Only Part 11's plug-pull proves a power cut.) |
| **2. Command runner** | S | Access hook, idempotency, epoch, audit chain, outbox, events, jobs, live stream; one real command, `settings.setHotelName` | The same key sent 50 times at once changes one row. A stream cut and reopened misses nothing. **After the database is swapped for an older copy, the epoch changes, screens reload and an old key is not run again.** A secret field is in no saved answer, audit line, outbox row, event or job. (Approvals come in Part 7, which repeats this test for them.) **With no sign-in yet, the running server refuses every command and stream.** |
| **3. People and sign-in** | S | Users, sessions, roles, screens, blocks, levels, leaving, lockout, owner's reset code, registered devices, the first and last step of first-run setup; a limit on live streams for each person; the first reads (`setup/start`, `people/me`, `people/staff`, `people/roles`, `it/devices`, `settings/hotel`) | `accounts.test.ts` passes against the server, apart from the lockout change (9.1). Taking a screen away stops its commands and its live events at once. |
| **4. Front end joins** | S (a), F (b, c) | (a) **Android certificate trial first**, then the certificate authority, whose key the rescue code of Part 11b locks, and "Connect this computer". **Creating the owner then works only on the server computer itself**, so nobody on the network can claim a new hotel first. Also: a separate limit on password checks for browsers that are not registered, so a flood from one laptop cannot hold up the desks; cookie names that start with `__Host-`, which browsers accept only over HTTPS. (The check that the `Host` header names the server came with Part 11b.) (b) Ids on bill lines (also in saved void approvals) and people, full dates, all in one change of `SHAPE`; name in one place; still in Nexura-UI and in try-out mode. (c) Import into `apps/web`, `useAction` (which never saves a secret input in session storage, 4.8), `pick`, mode switch, sign-in, the idle lock and setup on the server. Signing in where someone else is still signed in ends that session (the server side comes with it) | (a) A Windows desk and an Android tablet open a page with no warning, or the wrapper app is chosen. (b, c) Try-out mode passes all its tests. In server mode a new hotel is set up and staff sign in. |
| **5. Property and rooms** | S | Types, rooms, rates, tax, closures, `room_nights`, counting; the hotel's details, terms, extras and business date; the rooms step of setup | Every row-change case in 4.6 that needs no group passes. For 500 random hotels with bookings and closures but no groups, the count equals `nightOf`, or is below zero where `nightOf` says 0. |
| **6. Reservations** | S | (a) `bookings`, and `room_nights` made again with a reference to it; no booking before setup is finished. Bookings with folio and deposit, guests, assignment, swap, cancellation. (b) Groups, group folio, waitlist | (a) 200 desks ask for the last room and exactly one gets it. No booking is taken silently that has no single room. (b) The 500-hotel test runs again with groups. Two waiting guests are never offered the same suite. A room that comes back is offered to the next guest once, also after the server was off. |
| **7. Bills and approvals** | S | (a) Ledger, tax, payments, receipts, invoices, bill to company or group (creates `accounts`), and the late fee of a group that pays. (b) Discounts, voids, refunds, approvals; an approver decides on their own signed-in screen, never with a password at another desk (PRD A1); **one person must not become two approvers** through an account they made or whose password they reset, so the server compares who created or reset each approver's account | Random mixes always balance. Check-in total equals final total. A failed approval is still recorded as "too late". Nobody approves their own. |
| **8. Stay and the day** | S | (a) Check in, walk in, check out, move, extend, leave early; room state; ID numbers; keys with a pretend lock, which Part 18 replaces. (b) **`closeDay`**: move the date, run `extendClosures` in the same transaction (otherwise a room whose closure has run over could be on sale for up to an hour after an early close), post nights, write the day's journal, blockers, hotel day, several missed days; the clock check (4.4), which guards everything that runs by time | A simulated week with arrivals, stays, early leavers and two missed days ends with the right bills. At 7 a.m. with yesterday open, today's guests check in and out. A guest leaving at 5 a.m. on the due day pays for the night slept and no fee. The day's journal balances. Killing the server at any step leaves all or nothing. With the clock two years ahead or a day back, nothing is released, removed, charged or extended, and the hotel works on. |
| **9. Front desk live** | F (a), S (b) | (a) Front Office, Reservations, room board and a plain "Close the day" page: async, then on the server. (b) Load test and fixes | Two browsers sell the last room in Playwright and one is told no. 40 desks: 95% of commands under 100 ms. |
| **10. Signature** | S (a, c), F (b) | (a) The setting for each desk, which desk a computer is, pairing, requests and their messages (10.5), frozen cards, walk-ins, signing on this screen and on paper. (b) **The screens are built** in Nexura-UI (pull request 186): the tablet's page, the desk's side and the setting, with two windows of one browser talking to each other. What is left is to put the live events in the place of `openLink` in `signLink.ts`. (c) The signature pad: a trial of SigCaptX first, then the adapter, its permission and the test signature | (a, b) Signed with a real pen on the bought tablet. A changed rate makes the signature stale. A card printed a week later matches its hash. A desk changed from one device to another keeps and prints its old signatures. (c) **Signed on a real pad on a Windows desk, with the internet off**, after the card was read on the desk's screen. With the pad unplugged, the guest still checks in. The tablet does not wait for (c). |
| **11. Windows** | S | (a) Installer, service, disk test, upgrade with way back; it switches the PC's sleep off (4.4). (b) Backup and restore | On a clean Windows PC, no typing of commands. **The plug pulled 20 times during use: nothing confirmed is lost.** Restore on a second PC from an old backup with only the rescue code; no invoice number repeats. **Still unproven, to test here:** that on Windows only the service's account can read `hotel.key`. CI runs on Windows, but only in its own temporary folder, so it can't show this; the test of the file's rights is skipped there. |
| **12. Finance** | S (a, c), F (b) | (a) Accounts, write-offs, withholding, invoices, credit notes, journal, export. (b) The screens. (c) State consumption tax and the tourism levy on bills, once an accountant has said how | The journal balances for a simulated month with deposits, a group and a company. |
| **13. Housekeeping and guests** | S, F | (a) Assignment, inspection, rush, Do not disturb with the 24-hour check, and entering such a room (built, see below). (b) Guest requests, wake-ups, lost and found (built, see below). (c) Guest links | The cleaner cannot inspect their own room. Nobody decides or reviews an entry they took part in, an unused approval ends after 30 minutes, and a saved finding can't be changed. Laundry is on the bill once, and only when done. A wake-up call from while the server was off is loud at the start. A valuable leaves only when a witness confirms it on their own account. (c) Links tried on real phones with mobile data and with Private DNS on. |
| **14. Stores** | S, F | Movements, transfers, requests, counts, holds, orders, supplier bills | Balances equal the sum of movements after a random year. |
| **15. Restaurant** | S, F | Orders, kitchen, void, comp, pay, charge to room, table bookings, stock links | Paid-at-table sales appear in the day's revenue and VAT. |
| **16. Maintenance** | S, F | Faults, jobs, targets, parts, closures, planned work, assets, vendors, permits, safety | Parts leave stock at verification, not before. A closed room comes off sale that night only. |
| **17. Power** | S, F | Diesel, generators, meters, outages | One person cannot sign both sides of a delivery. |
| **18. Real locks** | S, F | TTLock, prepared codes, cards, door events, unlock, staff keys; a time limit on every job that uses the network, because a call that never ends holds up all later jobs of its kind | Tried on a real lock, online and with the internet cut for three days. |
| **18b. Gate log** (drawings approved on 31 December 2026) | S, F | Car visits, gate cards, plate search at check-in, questions to the gate, posts in Security, the tablet that writes offline (5.5). **Decided here:** whether the security supervisor may read guests' door codes (`showCode`), which no Security account may before | A tablet with no server for a day writes 200 cars, restarts, then sends: each is there once, with both times, also after sending twice and after a restore. A plate with no match reaches the supervisor after 10 minutes, and the guest is checked in meanwhile. **A test signs in as a gate officer, reads everything and listens to the stream during a busy day, and finds no guest's name, room or bill in what the server sent.** Tried on the real tablet. |
| **19. People and handover** | S, F | Attendance, leave, roster, teams, handover. Once attendance is there, only people at work can be given a room or go into one that is not to be disturbed (Part 13a asks only that they work here) | Both people sign; the cash count matches note by note. |
| **19b. Security's roster and outside guards** (screens approved on 31 December 2026) | S, F | Places on the roster, the security log, the guard company, its guards, shifts worked, the month's count (5.5). After 18b and 19; the bill itself needs 14 | A guard who was stopped is refused at the next request, and their live stream ends. An outside guard is refused a master key and a place that is not open to them, and is in no staff count. The company's supervisor is refused the hotel's own staff. A month with an unmarked shift is refused. A line in the security log can't be changed, also not by SQL. |
| **20. Fleet** | S, F | Requests, trips, fuel, licences, service | A trip after check-out becomes a late charge. |
| **21. Messages and notices** | S, F | Notices, routes, chat, announcements | Nobody is told of their own action. Urgent shows within 2 seconds. |
| **22. IT and printing** | S, F | Devices (kind, place, given to, last seen, lost), a list of open sessions per person, health, errors, printers | A receipt prints from a desk with the internet off. |
| **22b. Department setup under IT** (drawings approved on 31 December 2026) | S, F | All setup screens in one place, history of each change, requests to IT (5.5) | A department's manager is refused by every setup command, also when a manager opens the screen for them, and reads only their own page. IT may do all of it except role access and approvers. Each change shows who, when, before and after. A request is answered once, and who asked is told. |
| **22c. Receipt look** (drawings approved on 31 December 2026) | S, F | One look: style, name and line, logo, A4 colour, switches, message; 80 mm, 58 mm and A4 (5.5) | One receipt prints right on all three papers. After a change of style, a copy of an old receipt looks as it did. A file that is not a picture is refused. |
| **23. Central** | S | (a) Central on PostgreSQL, username sign-in, joining. (b) Sync, licences, cloud backup; a rule for the outbox of a hotel that never joins central, which would otherwise grow for ever | A hotel offline for 30 days catches up with nothing lost or doubled. **Restored from an old backup, then synced: central matches the hotel, and lost payments are listed.** One hotel cannot read another. |
| **24. Owner and platform screens** | F | The admin console and owner portal on central | Totals equal each branch's own. |
| **25. Reports and e-invoice** | S, F | Reports; sending invoices to the tax service through an approved provider | Invoices wait offline and go in order. |
| **26. Finish** | S, F | Remove old apps; data-protection jobs; outside security test; full rehearsal | A pretend hotel runs a week, with power and internet cuts, on the new system alone. |

**After the first hotel:** automatic updates, online card payments, overbooking numbers per room type.

**Online card payments are postponed, not forgotten.** The old server can take payments through Paystack and settle them (`LS/services/payments/`, 22 test cases, migration `0012`). The new front end has no online payment; desks record a card machine's reference. It also needs central to receive the provider's messages, because a hotel's server cannot be reached from the internet. Its best idea, that a retry never charges twice, is built into every command (4.8). The code stays in the repository's history, marked with a tag before Part 26 removes it.

**Printing (PRD open question 2).** Papers print through the browser. Kitchen and receipt printers with a network address are driven by the server, so a kitchen ticket prints even if the waiter's tablet closes.

**Working side by side.** While S does Parts 1 to 3, F does 4b and draws the `/sign` page. While S does 5 to 8, F does 4c and 9a. The contract for a part merges first, so F can build against it. Parts 13 to 22 can overlap once 12 is in.

**E-invoicing dates.** The tax service has published [go-live dates by yearly turnover](https://sovos.com/regulatory-updates/vat/nigeria-nrs-publishes-e-invoicing-timeline/): ₦1bn to ₦5bn went live in July 2026, with enforcement from January 2027; under ₦1bn goes live on 1 July 2027, with enforcement from January 2028. If the first hotel turns over more than ₦1bn, Part 25 must move up. Invoices must be [cleared by the service before a business buyer gets them](https://techcabal.com/2026/04/16/all-you-need-to-know-about-e-invoicing-in-nigeria/), which needs the internet. How that fits an offline hotel is **unverified** and needs the provider's answer.

**Housekeeping and Do not disturb (Part 13a, `modules/housekeeping`).** Gideon approved the drawings on 1 January 2027; the screens are in Nexura-UI pull request 188.

- **Cleaning** is dirty → cleaning → clean → inspected, one step at a time, and back to dirty from anywhere. Every step sends the room's `version`, so the second of two people gets `CHANGED`. Nobody sets a state by hand any more.
- **A room becomes dirty** at check-out, after a move, when it is cleaned again or fails inspection, and when a closure that had begun is ended by `reopenRoom` (a closure never ends by itself).
- **Inspection:** 10 of 12 must be right. Whoever had the room since it became dirty, also if it was taken back, and whoever started or finished it can't inspect it. Any other person with the screen can, as in the front end.
- **No `hk_tasks` table.** The room's own row says who it was given to and who worked on it. The 12 points are a constant in the contract, and each inspection keeps the words that failed; `checklists` come with Part 22b, where a hotel can edit them. Linen belongs to stores (Part 14).
- **A rush** counts only while that guest is still to come into that room today. So nothing has to end it, except a passed inspection.
- **Do not disturb belongs to the stay**, so it follows a move and ends at check-out. While it is on, nobody starts to clean or inspects. 24 hours after it began, or after someone last saw the guest, a check is due. Turned off and on again, it goes on from when it first began, unless someone recorded that they saw the guest in between. A check can be recorded for any guest in the house, also while it is off.
- **Turning it off is no way around a manager.** It needs a reason, which the log (`housekeeping.doNotDisturbLog`) shows with the name; so does letting it end sooner than was set. Whoever asked to go in can't do either while the request waits, after a no, or after taking the request back, for as long as that Do not disturb lasts. A colleague can, under their own name.
- **Asking to go in** makes an approval of the kind "room entry", without a bill or an amount. Only hotel managers decide, never the asker; the people a hotel named to decide about money do not see it. After a no, staff must write something new. It does not stop a day from being closed.
- **A yes opens the room for two different people, once, within 30 minutes.** `goIn` checks the time itself. The manager who said yes may be one of the two, because a small hotel at night may have only one manager and one colleague. Another manager then reviews the entry.
- **A request ends** in the same transaction in which Do not disturb goes off, the guest moves or leaves. Once staff are inside nothing ends it: they still say what they found.
- **In danger, staff go in first**, also while a request waits. Afterwards a manager reviews it who did not ask, go in, press the button or write the finding, and who is not someone who could have used the account of one who did (the same rule as for approvals). The review does not wait for the finding: an entry that nobody records stays among the alerts until a manager closes it with a note, and then nobody can record it any more.
- **A saved finding can't be changed**, nor an inspection or a welfare check: database triggers refuse it. "well" also counts as a welfare check. "needs help" shows as an alert for a day; Part 16 opens an incident from it.
- **The job `watchGuests`**, every 30 seconds and by the server's own time (4.4), turns Do not disturb off at its time, says once that a check is due, tells managers again after 5 minutes, and ends approvals that were not used.
- **"Told" means the live topic `doNotDisturb`** and the reads `housekeeping.entries` and `housekeeping.alerts`. Security reads only the alerts: a room, never a name. Notices that stay in someone's list come with Part 21.
- **A cleaner's account** gets rooms, states, people counts and times. It gets no name, booking, phone, ID number or bill, and sees only entries that they took part in. What is free text and may hold a name or a phone (requests with a booking, notes of checks, reasons for turning it off) is empty for a cleaner; a supervisor sees it and passes on what cleaning needs, or logs it as a request (13b). Live events carry the room, and those about bookings reach the Housekeeping screens without an id. `frontOffice.rooms` is no longer open to Housekeeping, because it gives the booking.
- What staff saw and found stays out of the audit log and is not sent to central.

**Guest requests, wake-ups, lost and found (Part 13b, `modules/guestRequests` and `modules/housekeeping`).** Built.

- **A request goes to one department.** Its kind decides: towels, cleaning, bedding, an extra bed and laundry go to Housekeeping, and the rest to the front desk. One person takes it, and a colleague can take it over. Every step is kept with who and when. The front desk and managers can handle all of them, as they answer to the guest; Housekeeping handles only its own.
- **A cleaner** sees the Housekeeping requests for their rooms and for rooms that nobody has, and those they took. They see the room, the kind, how many, the time and the pieces of a laundry. They see no name, booking or price, and **no text that anyone typed**: no program can tell which words are private. So the desk gives the number in `quantity`, and tells the cleaner anything else in person. Of closed requests, they see only those they had themselves.
- **Laundry costs money, and only when it is done.** The guest is told the price with VAT, and the server refuses if it is another (`PRICE_CHANGED`). The price and the VAT of each piece are kept with the request, and the guest pays exactly that, also when prices or the VAT rate change before it is done. "Done" puts one line for each piece on the guest's own bill, and the database lets each piece be charged once. Only the desk, a manager or a Housekeeping supervisor can drop laundry, with a reason. Laundry stays open at check-out and can still go on the bill after it, so `checkOut` returns it in `openLaundry` for the desk to settle with the guest. Everything else that is open then is closed as "not done: The guest checked out".
- **A wake-up call rings until a person deals with it.** `guestRequests.wakeUps` lists every call that is due. It leaves the list only when someone says that the guest answered, gives a reason to drop it, or the guest checks out. "No answer" keeps it ringing. After 5 minutes it is marked as missed and told again. Nobody can tick one off more than 10 minutes early. A time that has just passed is tomorrow, so `addRequest` returns `dueAt` and the screen says the day.
- **When things go wrong with a call.** If the server was off at that time, the call is on the list as soon as it starts. While the server does not know the time (4.4), all open calls are listed with `isTimeUnsure`, and no new one is promised. A call belongs to the stay, so it follows the guest to another room. Do not disturb does not stop it, because the guest asked for it: the screen shows both. An answer, or none, also counts as a welfare check.
- **Nothing rings while the server is down.** The screens must keep the last list they had and ring by their own clock, and a paper list on the evening round is still wise.
- **Lost and found.** An item has who found it, where and when, and who logged it. Each move, return, parcel or disposal is a new step with who did it. The database refuses to change or delete an item or a step, and refuses any step after the item has gone. The guest is the one who last got a key to that room by then. Every check-in and every move gives a key, so this is right also for a guest who moved on the day they came, which the nights (`room_nights`) no longer show. Cleaners log what they find and see only that. They give nothing out.
- **What is valuable (decided here; the blueprint said nothing).** Electronics, money, valuables, jewellery and documents always count when they are logged. Anyone may mark another item as valuable later. Only a hotel manager may say that one is not, with a reason.
- **A valuable leaves its place only when a witness confirms it on their own account.** Whoever takes it out names the witness. Until the witness confirms, nothing is done (`isWaiting`). The witness sees what it is and who gets it in `toWitness`, and confirms or declines within 30 minutes. A witness can't be a cleaner, nor an account that may be the same person by the rule for approvals: an account that the asker made, or gave its password. In a hotel where the owner made every account, the owner is the witness of others. Nobody can witness for the owner then.
- **Who says that an item is not valuable doesn't also give it out alone.** They need a witness too, whether they logged it or took the mark off. Otherwise one person could log a ring as clothing and give it to nobody.
- **Thrown away:** a valuable only by a hotel manager, with a witness, and nothing before it was in the book for 30 days.
- **Who received it:** name, phone, kind of ID and only the last four characters of its number, not the whole number as in the first drawing. That is enough to settle a dispute, and the hotel keeps one ID number less. None of it goes into the audit log or to central. The delivery cost is an ordinary charge.

**Guest links are Part 13c, and are not built.** They need their own port, their own pages and their own limits, which is too much for the same pull request. **They stay switched off outside tests until there is HTTPS (Part 4a) and an outside address (Part 23), and no setting can turn them on before that.** When they are built:

- The token is long and random, and only its hash is stored. It is for one stay, and ends at check-out or when staff end it.
- It reaches that stay's own requests and bill, and the few commands a guest may use, such as asking for towels. It never shows a door code, a room number, an ID number or another guest.
- A staff cookie gives a guest page nothing, and a guest token gives nothing on the staff port.
- Wrong tokens and the number of requests are limited.
- To open one on a real phone, the hotel needs a domain name and a public certificate (9.5), and the phone must be on the hotel's Wi-Fi. On mobile data, or before the guest arrives, it needs central.

---

## 13. Risks and open questions

### Risks

| Risk | What is done about it |
|---|---|
| Chrome on Android refuses the hotel's certificate | One-day trial at the start of Part 4a; a small wrapper app is the way out. |
| The lock encoder does not work offline, or prepared codes behave differently on the hotel's lock model | Test on a real lock before Part 18. The metal key stays the last step. |
| Old tested behaviour is lost in the rewrite | Appendix B, checked part by part. |
| A cheap PC disk that loses saved data | Disk test in the installer, UPS, plug-pull test in Part 11. |
| Moving the screens takes longer than planned | One department at a time; try-out mode stays whole. |
| Two threads change the same code | The contract merges first. S owns `apps/server` and `packages`, F owns `apps/web`. Short named freezes. |
| The hotel's only server PC fails | Restore on any PC. A second PC with the newest backup is worth offering to bigger hotels. |

### Least certain decisions

1. **SQLite, not PostgreSQL.** Right for one hotel of ordinary size. Part 9's load test decides.
2. **Moving the front end into this repository.** Right for drift, but it may end easy use of Figma Make.
3. **Actions stop when the server can't be reached.** Safe, but the front desk needs a cable, not Wi-Fi. The gate log is the one planned exception (5.5).
4. **Money taken before Finance closes yesterday counts as yesterday's.** Usual in hotels, but a late close puts breakfast sales on the wrong day. Finance should look at one example, with a printed bill and a day's journal, before the first hotel goes live. The journal exists since Part 8b.

### What only Gideon can answer

None of these stops the build. Each has a default.

| Question | If there is no answer |
|---|---|
| Is any hotel using the old server with real records? | Assumed no; a new database is started. |
| Borrow an Android tablet for the certificate trial, then buy one with a pen and stand | The trial uses an ordinary Android phone. Parts 10a and 10b are not called done. |
| Buy or borrow one Wacom STU pad, to prove that choice | Part 10c is not called done, and the settings page marks the pad "not tested yet". |
| Lend one TTLock lock, gateway and card encoder, with a TTLock developer account | Part 18 stays on the pretend lock. |
| A Windows PC like the hotel's, with a UPS | Part 11 uses a virtual machine and is not called done. |
| Accounts to pay for: central hosting, a domain, an Inno Setup licence, a Windows code-signing certificate | Central runs locally; the installer is for testing only. |
| A Nigerian lawyer to check sections 9.4 and 10.3 and write the data agreement | The text stays marked as unchecked. |
| Is Figma Make still used? | Assumed no after Part 4c. |
| What does an added night cost when a guest in the house stays longer: the price of their last night, or today's price? | Each night's own price for that date, which the desk tells the guest first. The coordinator chose this until there is an answer. The other answer changes one line. |
| Turnover of the first hotel (for the e-invoice date) | Assumed under ₦1bn. |

---

## Appendix A. Every front end record and where it goes

Files are in `UI/mock/` unless marked. "Settings" is one table of named, checked values with history.

| File and holders | Tables | Part |
|---|---|---|
| `accounts` ACCOUNTS, FAILS, RESERVED, RECOVERY | `users`, `sessions`, `sign_in_failures`, `owner_reset_codes` (hash only). RESERVED needs no table: the owner's account exists from the first step of setup. | 3 |
| `staff` STAFF; `hr`, `staffLogin` | `staff` (level, post, person blocks in `person_blocks`) | 3, 19 |
| `roleAccess` CHANGES | `roles` (version), `role_departments`, `role_closed_screens` | 3 |
| `hotelSetup`; `firstSteps`; `hotel` BUSINESS_DATE, PROPERTY_PROFILE (`UI/constants.ts`); `day` | `hotel` (one row), `business_days`, settings | 3, 5, 8 |
| `property` ROOMS, ROOM_TYPES, RATE_PLANS | `rooms`, `room_types`, `room_type_prices`, `rate_plans`, `rate_plan_types`, `rate_plan_prices`, `rate_days`, `night_rules`. A room's number is a label; its id is separate. | 5 |
| `tax` TAX | `tax_codes`, also for the withholding rate; the tax withheld is a row in `payments` | 5, 12 |
| `bookingPolicy`, `extras` | settings; `extras` (airport pickups too, priced per trip) | 5 |
| `frontOffice` STAYS, ARRIVALS, LATER, DEPARTED, NO_SHOWS, CANCELLED, ENDED | `bookings` by status, `room_nights`, `booking_extras` (6); `booking_notes`, and the room and times of the stay (8) | 6, 8 |
| `frontOffice` CHARGES, PAYMENTS, REFUNDS, MOVED_OFF, EARNED | `folios`, `folio_entries`, `payments`, `payment_allocations` (their smallest form in 6, the rest in 7), `refunds`. `reversed` → a reversal entry; `movedTo` → a pair of entries; EARNED → not needed (nightly entries). | 7 |
| `cancellation` LIST | `booking_endings` | 6 |
| `groups` GROUPS | `groups`, `group_rooms`, `bookings.group_id` (the rooming list), a group folio and its deposit | 6, 7 |
| `waitlist` WAITLIST | `waitlist`, `waitlist_offers`, `offered_nights` | 6 |
| `guests` PROFILES | `guests`, `guest_notes` (6); `guest_ids`, encrypted (8) | 6, 8 |
| `guestRequests` REQUESTS; `guestServices` PLANS | `guest_requests` (wake-ups and laundry are kinds), `laundry_pieces`, `guest_request_steps` (13b); `meal_plans`, `booking_meals` with the restaurant | 13, 15 |
| `guestLinks` LINKS | `guest_links` (hash only) | 13c |
| `approvals` LIST, APPROVERS, NAMED | `approvals`, `department_approvers`, and `reductions` for what was taken off a stay | 7 |
| `finance` ACCOUNTS, RECEIPTS, DAYS; `settle` | `accounts`, `payments` and `payment_allocations` for what companies pay, `business_days` | 7, 8, 12 |
| `ledgerExport` ACCOUNTS, HISTORY | `gl_accounts`, `journal_lines`, `journal_exports` | 8, 12 |
| `invoices`, `papers`, `printTemplates` | `documents` (as issued), `invoice_entries`, `number_series`, `signatures` (with the card as signed), settings | 7, 10, 12 |
| `payables` PAID, GUARD_BILLS | `supplier_bills`, `supplier_payments` | 14, 19b |
| `securityRoster` STANDS, ASKS, TOLD; `securityLog` LINES; `guardCompany` SET; `guards` LINES, SENT, ASKED | `roster_places`, `cannot_come`, `security_log`, `guard_companies`, `guard_shifts`, `guard_months`; who was asked to send a guard is a line in the log | 19b |
| `signing` DESKS | `sign_desks` (the setting and the pair code), `sign_tablets`; the open requests are `sign_requests` | 10 |
| `housekeeping` SEEN, CHECKLIST, INSPECTIONS, FOUND_ITEMS | `room_cleaning` (8), `inspections` (13a), `found_items`, `found_item_steps`, `found_item_values`, `found_item_asks` (13b), `checklists` (22b) | 8, 13, 22 |
| `roomEntry` LIST | `room_entries` | 13 |
| `roomSignals` RUSHES, DND_SINCE, CHECKS, TOLD | `rushes`, `do_not_disturb`, `welfare_checks`; closures → `room_closures`, `closed_nights` | 5, 13 |
| `maintenance` LIST, REPORTS, SLA_RULES, PRIORITIES, WO_CATEGORIES, hold reasons; `maintenanceHome` FIXED | `work_orders`, `wo_events`, `wo_parts`, `wo_purchases`, `fault_reports`, `sla_rules`, `sla_targets`, `wo_lists` | 16 |
| `maintenance` CLOSED | Not needed: it pauses the demo clock while the browser is shut. | – |
| `ppm` ASSETS, CHECKLISTS, SCHEDULES | `assets`, `checklists` (reusable), `ppm_schedules`, `ppm_runs` | 16 |
| `setup` MONEY, GENSETS, TANKS, SUPPLIES | settings (maintenance money rules), `generator_profiles`, `tanks`, `supplies` | 16, 17 |
| `power` DIPS, DELIVERIES, ISSUES, RUNS, STREAK, SAVED, LEVEL | `dips`, `deliveries`, `fuel_draws` (tank to generator), `generator_runs`, `reconciliations`; STREAK and LEVEL are worked out | 17 |
| `gensetLog`, `changeover`, `load`, `meters` | `generator_log`, `outages`, `load_readings`, `meters`, `meter_readings` | 17 |
| `permits` LIST; `safety` INCIDENTS | `permits`, `safety_incidents` | 16 |
| `vendors` LIST, PAST, CALLS, JOBS | `vendors`, `vendor_calls`, `vendor_jobs` | 16 |
| `stores` ITEMS, LEDGER, HELD, CLAIM, KEEPERS, count | `items`, `item_minimums`, `stock_movements`, `stock_balances`, `stock_holds`, `store_keepers`, `stock_counts`, `count_lines` | 14 |
| `requisitions`; `purchasing` SUPPLIERS, LIST | `requisitions`, `requisition_lines`, `suppliers`, `purchase_orders`, `po_lines` | 14 |
| `restaurant` MENU, TABLES, ORDERS, LINKS, NEEDS; `restaurant-posHome` LATE_MINUTES | `menu_items`, `dining_tables`, `pos_orders`, `pos_lines`, `menu_stock_links` (sold item, key ingredient), settings | 15 |
| `dining` BOOKINGS | `table_bookings` | 15 |
| `fleet` TRIPS; `dispatch` | `trips`, `vehicle_requests` | 20 |
| `vehicles` VEHICLES, LICENCES; `fuel` FILLS | `vehicles`, `driver_licences`, `vehicle_services`, `fuel_fills` | 20 |
| `UI/constants.ts:173` shift proposals; `roster`, `teamRoster`, `teams` | `shift_proposals`, `teams`, `shift_types`, `shift_patterns`, `roster_days` | 19 |
| `attendance`, `leave` | `attendance`, `leave_requests`, `leave_types` | 19 |
| `handover`, `teamHandover` | `handovers`, `handover_counts` | 19 |
| `access` SETTINGS, SYSTEM, FEE, KEYS, LOG, DEPARTED | `door_keys` (8); settings, `key_events`, `reserve_codes` (18). The queue of jobs does the work of a table of lock jobs. | 8, 18 |
| `doors` EVENTS, SEEN; `staffKeys` KEYS, LOG | `locks`, `door_events`, `unlock_requests`, `staff_keys`, `staff_key_events` | 18 |
| `messages`, `announcements` | `threads`, `messages`, `announcements`, `announcement_reads` | 21 |
| `notify` TABLE; `inbox` | `notice_routes`, `notices` | 21 |
| `devices` DEVICES; `hotelPrefs` SYNC, PRINTERS, PREFS | `devices`, `sign_desks` (where its guests sign; the history is in the audit log), `sign_tablets`, `printers`, `user_preferences`, settings | 3, 22 |
| `deptSetup` KEPT, `UI/departments` chosen, `settings` LOG | `departments`, settings with history | 3, 22 |
| `system` SERVER, BACKUPS; `errors` LOG; `activity` | `backups`, `error_log`, a view of `audit_log` | 11, 22 |
| `portalExtensions` | Tables at central | 23, 24 |

System tables with no screen: `epochs`, `server_clock`, `counters`, `number_series`, `restores`, `backup_settings`, `rescue_codes`, `outbox`, `events`, `jobs`, `idempotency_keys`, `files`, `signatures`, `audit_log`, `schema_migrations`.

**No table needed**, because they only calculate or format: the `*Home` files apart from the settings named above, `rooms`, `quickCheckIn`, `handshake`, `code39`, `csv`, `priceLines`, `reports`, `words`. `fieldApp` is sample data for the later Android app.

## Appendix B. What happens to the old server's tests

Counts are written cases. **Move** means nearly unchanged; **rewrite** means the behaviour is kept and tested against new tables. A part is not done until its rows are.

| Test file (cases) | Fate | Part |
|---|---|---|
| `money` (25) | Move | 1 |
| `migrations` (15) | Move. Dropped: adopting an old server's database, which is now refused (3 cases, with the two about its money columns), and restoring by itself after a failed migration. A failed migration is undone, and the copy made before it is kept; restoring is Part 11's job, because it needs a new epoch. | 1 |
| `request-hygiene` (6) | Move | 1 |
| `secrets` (8) | Rewrite: random key files, rescue code. Part 4a needs the first key, for the certificate authority. | 4a, 11 |
| `concurrency` (6) | Rewrite against the command runner. Part 2: a failure part-way leaves nothing (2 cases). Part 6: the last room, the unique index and same-day turnover (3). Part 8a: 20 check-ins at once (1), and also two programs for one booking and for one room, 50 times each. | 2, 6, 8 |
| `auth-login` (9) | Rewritten for usernames. **Changed:** the old server never locked, it only slowed down; now five tries lock one device (9.1). | 3 |
| `rbac-permissions` (5), `route-permissions` (5) | Rewritten for screens. A role is changed for everyone who has it at once, without ending their sessions. | 3 |
| `security` (13) | Rewritten in Part 3: origins, now with the server's own address (3 cases), safe headers, hiding who tried to sign in, unlocking (2), and listening on this computer alone. Dropped: signing keys (3), because sessions are random tokens, and listening everywhere in development. Part 4a: HSTS. | 3, 4a |
| `availability` (23) | Rewrite against `room_nights`. Part 5: counting, closed nights, dated prices, one night's price, shortest stay, a manager's rights. Dropped: controlled overbooking and derived plans, which the front end does not have. Part 6: the same through booking commands. | 5, 6 |
| `cancellation` (21) | Rewrite with the new fee rule | 6 |
| `ledger` (15), `tax` (25) | Move. Part 5 has the dated rates and who may change them; Part 7a: the ledger is rewritten against the new entries, with random mixes that must balance, and the tax lines on bills. Part 7b: voids, discounts, rates and refunds, in the same random mixes. | 5, 7 |
| `documents` (21) | Rewritten: numbers in order also from two processes, each document as issued, a new series with a reason. Part 11: the restore that begins one. | 7, 11 |
| `front-desk` (21), `reservations-lifecycle` (4) | Rewritten in Part 8a: check-in, walk-in, moves, extensions and check-out. Part 6 has those about dates, types, no-shows and search. | 6, 8 |
| `night-audit` (10) | Rewritten in Part 8b (`days`, `dayStops`, and the random mixes). Dropped: closing by itself, automatic no-shows. Added: missed days, the journal | 8 |
| `offline-continue` (4) | Rewritten in Part 8b: killed while it closes a day (`dayStops`), and off for two weeks (`clock`) | 8 |
| `backup-health` (19) | Rewrite with the new key and restore | 11 |
| `doorlock` (10) | Rewrite | 18 |
| `payments` (22) | Postponed with online cards. Its "never twice" cases are rewritten now (3): the same key gives one change, a missing key is refused, and a repeat gives the first answer. **Changed:** the old server also repeated a failure; now a refusal is not kept (4.8). | 2 |
| `updater` (23) | Dropped: it swaps Docker containers | – |
