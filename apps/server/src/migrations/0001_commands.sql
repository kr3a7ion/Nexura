-- What every command needs: who did what, what to tell the screens and central, and
-- what to do afterwards. Times are milliseconds since 1970.

-- One row for each unbroken life of the database. The last row is the current one.
CREATE TABLE epochs (
  n          INTEGER PRIMARY KEY AUTOINCREMENT,
  epoch      TEXT    NOT NULL UNIQUE,
  started_at INTEGER NOT NULL,
  -- The last outbox row before it began. Central is told where the old epoch ended.
  after_seq  INTEGER NOT NULL
);

CREATE TABLE audit_log (
  n             INTEGER PRIMARY KEY,
  at            INTEGER NOT NULL,
  epoch         TEXT    NOT NULL,
  command       TEXT    NOT NULL,
  -- Empty when the server itself did it.
  person_id     TEXT,
  device_id     TEXT,
  request_id    TEXT,
  record        TEXT,
  record_id     TEXT,
  before        TEXT,
  after         TEXT,
  -- Empty until the hotel has business days (Part 8).
  business_date TEXT,
  previous_hash TEXT    NOT NULL,
  hash          TEXT    NOT NULL
);

CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is only added to');
END;

CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is only added to');
END;

-- Changes waiting to go to central. AUTOINCREMENT, so that a number is never used twice.
CREATE TABLE outbox (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  epoch       TEXT    NOT NULL,
  record_type TEXT    NOT NULL,
  record_id   TEXT    NOT NULL,
  version     INTEGER NOT NULL,
  op          TEXT    NOT NULL CHECK (op IN ('save', 'delete')),
  data        TEXT,
  at          INTEGER NOT NULL
);

-- What changed, for open screens. Kept for 48 hours.
CREATE TABLE events (
  seq       INTEGER PRIMARY KEY AUTOINCREMENT,
  epoch     TEXT    NOT NULL,
  topic     TEXT    NOT NULL,
  record    TEXT    NOT NULL,
  record_id TEXT    NOT NULL,
  version   INTEGER NOT NULL,
  at        INTEGER NOT NULL
);

CREATE TABLE jobs (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  kind     TEXT    NOT NULL,
  data     TEXT    NOT NULL,
  run_at   INTEGER NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX jobs_due ON jobs (kind, run_at);

-- The answer to each press, kept for 7 days, so that sending it twice does it once.
CREATE TABLE idempotency_keys (
  key          TEXT    PRIMARY KEY,
  request_hash TEXT    NOT NULL,
  answer       TEXT    NOT NULL,
  -- 1 when the answer held a secret, which is not in it.
  has_secret   INTEGER NOT NULL,
  at           INTEGER NOT NULL
);

-- The hotel itself: always one row. First-run setup (Part 3) fills it in.
CREATE TABLE hotel (
  id         TEXT    PRIMARY KEY,
  name       TEXT    NOT NULL,
  version    INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX hotel_one_row ON hotel ((1));
INSERT INTO hotel (id, name, version, updated_at) VALUES (lower(hex(randomblob(16))), '', 1, unixepoch() * 1000);
