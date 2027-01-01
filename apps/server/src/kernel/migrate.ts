// Brings the database up to the version this program needs. Migrations are plain SQL files
// named 0001_name.sql. An applied file never changes: a new change is a new file.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Logger } from "pino";
import type { Db } from "./db.ts";
import { immediateTransaction } from "./tx.ts";

interface Migration {
  version: number;
  name: string;
  sql: string;
  checksum: string;
}

/** The ones this program comes with. */
export const MIGRATIONS = path.join(import.meta.dirname, "..", "migrations");

export interface MigrationOptions {
  migrationsDir: string;
  /** Where a copy of the database goes before it is changed. */
  backupDir: string;
  log?: Logger;
}

export interface MigrationOutcome {
  schemaVersion: number;
  applied: number[];
  snapshot: string | null;
}

export class FutureSchemaError extends Error {
  readonly databaseVersion: number;
  readonly programVersion: number;

  constructor(databaseVersion: number, programVersion: number) {
    super(
      `The database (version ${databaseVersion}) is newer than this program (version ${programVersion}). ` +
        "Install the newer program again, or restore a backup from before the upgrade.",
    );
    this.databaseVersion = databaseVersion;
    this.programVersion = programVersion;
  }
}

export class UnknownDatabaseError extends Error {
  constructor(file: string) {
    super(`${file} was not made by this program, so it was left alone. Choose another data folder.`);
  }
}

/** The files and the database disagree about what was applied, so nothing is changed. */
export class MigrationHistoryError extends Error {}

export class MigrationFailedError extends Error {
  readonly snapshot: string | null;

  constructor({ version, name }: Migration, cause: unknown, snapshot: string | null) {
    super(`Migration ${version} (${name}) failed. The database is still at the version before it.`, { cause });
    this.snapshot = snapshot;
  }
}

/**
 * True when a migration starts or ends a transaction itself. The runner's own
 * transaction would end early, and a failure would leave half a change behind.
 */
function controlsTransaction(sql: string): boolean {
  const code = sql
    .replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"(?:[^"]|"")*"/g, " ")
    // A trigger has a BEGIN and an END of its own.
    .replace(/\bCREATE\s+(TEMP\s+|TEMPORARY\s+)?TRIGGER\b[\s\S]*?;\s*END\s*(;|$)/gi, ";");
  return /(^|;)\s*(BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(code);
}

export function loadMigrations(dir: string): Migration[] {
  if (!fs.existsSync(dir)) return [];
  const migrations = fs.readdirSync(dir).map((file) => {
    const [, version, name] = /^(\d{4})_(\w+)\.sql$/.exec(file) ?? [];
    if (!version || !name) throw new Error(`A migration must be named like 0001_name.sql, got ${file}`);
    const sql = fs.readFileSync(path.join(dir, file), "utf8");
    if (controlsTransaction(sql)) throw new Error(`${file} must not control its own transaction. The server runs it in one.`);
    // Git may check a file out with Windows line endings. That is not a change.
    const checksum = crypto.createHash("sha256").update(sql.replaceAll("\r\n", "\n")).digest("hex");
    return { version: Number(version), name, sql, checksum };
  });

  migrations.sort((a, b) => a.version - b.version);
  for (const [i, { version }] of migrations.entries()) {
    if (version === migrations[i - 1]?.version) throw new Error(`Two migrations have the same number: ${version}`);
  }
  return migrations;
}

/** The newest database this program knows. */
export const programVersion = (): number => loadMigrations(MIGRATIONS).at(-1)?.version ?? 0;

function tableExists(db: Db, condition: string): boolean {
  return db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND ${condition}`).get() !== undefined;
}

type Applied = Pick<Migration, "version" | "name" | "checksum">;

function readApplied(db: Db): Applied[] {
  if (!tableExists(db, "name = 'schema_migrations'")) return [];
  return db.prepare("SELECT version, name, checksum FROM schema_migrations ORDER BY version").all() as Applied[];
}

/** Returns the migrations still to apply, after checking that the applied ones are all here and unchanged. */
function findPending(migrations: Migration[], applied: Applied[]): Migration[] {
  for (const { version, name, checksum } of applied) {
    const file = migrations.find((migration) => migration.version === version);
    if (!file) throw new MigrationHistoryError(`Migration ${version} (${name}) was applied, but its file is missing.`);
    if (file.checksum !== checksum) {
      throw new MigrationHistoryError(
        `Migration ${version} (${name}) was changed after it was applied. Put it back, and add a new one instead.`,
      );
    }
  }
  const latest = applied.at(-1)?.version ?? 0;
  const pending = migrations.filter(({ version }) => !applied.some((done) => done.version === version));
  const late = pending.find(({ version }) => version < latest);
  if (late) {
    throw new MigrationHistoryError(`Migration ${late.version} (${late.name}) is new. Give it a number above ${latest}.`);
  }
  return pending;
}

/** Copies the database. Without a copy there is no way back from a bad upgrade, so a failure stops it. */
function takeSnapshot(db: Db, backupDir: string, from: number, to: number): string {
  // One name per upgrade, so a server that keeps failing and restarting does not fill the disk.
  const file = path.join(backupDir, `before-migration-${from}-to-${to}.db`);
  try {
    fs.mkdirSync(backupDir, { recursive: true });
    fs.rmSync(file, { force: true });
    db.prepare("VACUUM INTO ?").run(file);
    return file;
  } catch (err) {
    throw new Error("The database could not be copied before the upgrade, so nothing was changed.", { cause: err });
  }
}

/** Applies one migration completely, or not at all. */
function applyMigration(db: Db, { version, name, sql, checksum }: Migration): void {
  const startedAt = Date.now();
  immediateTransaction(db, () => {
    db.exec(sql);
    const [broken] = db.pragma("foreign_key_check") as { table: string; parent: string }[];
    if (broken) throw new Error(`Rows in ${broken.table} refer to rows in ${broken.parent} that do not exist.`);
    db.prepare("INSERT INTO schema_migrations VALUES (?, ?, ?, ?, ?)")
      .run(version, name, startedAt, checksum, Date.now() - startedAt);
  });
}

export function runMigrations(db: Db, { migrationsDir, backupDir, log }: MigrationOptions): MigrationOutcome {
  const migrations = loadMigrations(migrationsDir);
  const applied = readApplied(db);
  const databaseVersion = applied.at(-1)?.version ?? 0;
  const programVersion = migrations.at(-1)?.version ?? 0;

  if (applied.length === 0 && tableExists(db, "name <> 'schema_migrations' AND name NOT LIKE 'sqlite_%'")) {
    throw new UnknownDatabaseError(db.name);
  }
  if (databaseVersion > programVersion) throw new FutureSchemaError(databaseVersion, programVersion);
  const pending = findPending(migrations, applied);

  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version     INTEGER PRIMARY KEY,
    name        TEXT    NOT NULL,
    applied_at  INTEGER NOT NULL,
    checksum    TEXT    NOT NULL,
    duration_ms INTEGER NOT NULL
  )`);

  const snapshot = pending.length > 0 && applied.length > 0
    ? takeSnapshot(db, backupDir, databaseVersion, programVersion)
    : null;

  // SQLite changes a table by making a new one and dropping the old. With foreign keys on,
  // that drop would delete every child row that cascades. This cannot be switched inside a
  // transaction, so it is off for the whole run, and each migration checks its references.
  db.pragma("foreign_keys = OFF");
  try {
    for (const migration of pending) {
      try {
        applyMigration(db, migration);
      } catch (err) {
        throw new MigrationFailedError(migration, err, snapshot);
      }
      log?.info({ version: migration.version, migration: migration.name }, "migration applied");
    }
  } finally {
    db.pragma("foreign_keys = ON");
  }

  return { schemaVersion: programVersion, applied: pending.map(({ version }) => version), snapshot };
}
