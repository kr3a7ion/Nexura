-- Backups, the rescue code that opens them, and what a restore leaves behind (section 8.4).

-- One row, beside the hotel's.
CREATE TABLE backup_settings (
  id     INTEGER PRIMARY KEY CHECK (id = 1),
  folder TEXT
);
INSERT INTO backup_settings (id) VALUES (1);

-- The code in use, and a newer one that the owner has not typed back yet. The codes themselves are kept nowhere.
CREATE TABLE rescue_codes (
  id           INTEGER PRIMARY KEY,
  -- What backups are encrypted with, sealed with hotel.key. Each code has its own.
  sealed_key   BLOB    NOT NULL,
  -- The same key, locked with the code. Every backup carries it.
  rescue_lock  TEXT    NOT NULL,
  made_at      INTEGER NOT NULL,
  made_by      TEXT    NOT NULL REFERENCES staff (id),
  -- Empty until the owner typed it back, which shows that the code is on paper. Until then no backup uses it.
  confirmed_at INTEGER
);

CREATE TABLE backups (
  id              INTEGER PRIMARY KEY,
  at              INTEGER NOT NULL,
  -- Both empty when it failed.
  file            TEXT,
  bytes           INTEGER,
  failure         TEXT,
  is_on_same_disk INTEGER NOT NULL CHECK (is_on_same_disk IN (0, 1)),
  -- Empty for one the server made by itself.
  asked_by        TEXT    REFERENCES staff (id),
  CHECK ((failure IS NULL) = (file IS NOT NULL) AND (file IS NULL) = (bytes IS NULL))
);

CREATE TABLE restores (
  n           INTEGER PRIMARY KEY,
  at          INTEGER NOT NULL,
  -- The time the hotel went back to.
  restored_to INTEGER NOT NULL,
  -- A typed name: nobody could sign in yet.
  by_name     TEXT    NOT NULL
);

-- After every return to an earlier copy of the database, all new numbers get other letters: RCT-K7QX-00413, BK-K7QX-2802.
-- Numbers given out since that copy may be on paper, while their records are lost. The row says so for the auditor: which
-- receipt and invoice are the last ones known of the series before.
CREATE TABLE number_series (
  n            INTEGER PRIMARY KEY,
  letters      TEXT    NOT NULL UNIQUE,
  begun_at     INTEGER NOT NULL,
  -- Empty when there was none.
  last_receipt TEXT,
  last_invoice TEXT,
  reason       TEXT    NOT NULL
);
CREATE TRIGGER number_series_no_update BEFORE UPDATE ON number_series
BEGIN
  SELECT RAISE(ABORT, 'number_series is only added to');
END;
CREATE TRIGGER number_series_no_delete BEFORE DELETE ON number_series
BEGIN
  SELECT RAISE(ABORT, 'number_series is only added to');
END;

-- The count goes on in a new series, so no number is ever left out, and there are no gaps to list. Nothing ever wrote one.
DROP TRIGGER documents_in_order;
DROP TABLE number_gaps;
CREATE TRIGGER documents_in_order BEFORE INSERT ON documents
WHEN NEW.n <> 1 + coalesce((SELECT max(n) FROM documents WHERE kind = NEW.kind), 0)
BEGIN
  SELECT RAISE(ABORT, 'a document number was skipped or used twice');
END;
