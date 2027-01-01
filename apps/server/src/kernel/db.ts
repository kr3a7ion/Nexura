import Database from "better-sqlite3";

export type Db = Database.Database;

/** The only way to open the database. SQLite forgets these settings, so each connection must set them. */
export function openDatabase(file: string): Db {
  const db = new Database(file);
  // Readers do not wait for the writer.
  db.pragma("journal_mode = WAL");
  // A commit is on the disk before it returns. The driver lowers this to NORMAL in WAL
  // mode, and then a power cut can lose work a screen has already called done.
  db.pragma("synchronous = FULL");
  db.pragma("foreign_keys = ON");
  // Without this, INSERT OR REPLACE deletes a row of the ledger or the audit log, and no trigger stops it.
  db.pragma("recursive_triggers = ON");
  // What is deleted is written over, so the details of a guest do not stay behind in the file.
  db.pragma("secure_delete = ON");
  return db;
}
