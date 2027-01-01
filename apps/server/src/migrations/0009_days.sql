-- Closing the day, the journal of each closed day, and the clock of the server computer.

-- The last time the server knew. Empty until the first start, when the computer is believed.
CREATE TABLE server_clock (
  n            INTEGER PRIMARY KEY CHECK (n = 1),
  known_at     INTEGER,
  -- Set while the clock is in doubt.
  doubted_at   INTEGER,
  -- 1 after someone confirmed the time, until a manager closes a day by it.
  is_confirmed INTEGER NOT NULL DEFAULT 0 CHECK (is_confirmed IN (0, 1))
);
INSERT INTO server_clock (n) VALUES (1);

-- One row for each closed day. The open one is hotel.business_date.
CREATE TABLE business_days (
  day           TEXT    PRIMARY KEY,
  closed_at     INTEGER NOT NULL,
  closed_by     TEXT    NOT NULL REFERENCES staff (id),
  -- 1 when the next day had ended too.
  is_late       INTEGER NOT NULL CHECK (is_late IN (0, 1)),
  rooms_sold    INTEGER NOT NULL,
  rooms_to_sell INTEGER NOT NULL,
  -- On all bills together, for what was charged by then.
  owed_kobo     INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE journal_lines (
  day         TEXT    NOT NULL REFERENCES business_days (day) DEFERRABLE INITIALLY DEFERRED,
  part        TEXT    NOT NULL CHECK (part IN ('charges', 'payments', 'refunds', 'deposits')),
  account     TEXT    NOT NULL,
  debit_kobo  INTEGER NOT NULL CHECK (debit_kobo >= 0),
  credit_kobo INTEGER NOT NULL CHECK (credit_kobo >= 0),
  PRIMARY KEY (day, part, account),
  CHECK ((debit_kobo = 0) <> (credit_kobo = 0))
);

-- Each payment, and each part moved to another bill or given back, counts on the day it happened. Until now no day was
-- ever closed, so that is the day of the payment.
ALTER TABLE payment_allocations ADD COLUMN business_date TEXT;
DROP TRIGGER payment_allocations_no_update;
UPDATE payment_allocations SET business_date = (SELECT business_date FROM payments WHERE id = payment_id);
CREATE TRIGGER payment_allocations_no_update BEFORE UPDATE ON payment_allocations
BEGIN
  SELECT RAISE(ABORT, 'payment_allocations is only added to');
END;
CREATE INDEX folio_entries_day ON folio_entries (business_date);
CREATE INDEX payments_day ON payments (business_date);
CREATE INDEX payment_allocations_day ON payment_allocations (business_date);

-- The books move on one day at a time, when that day has been closed.
CREATE TRIGGER business_days_open_one BEFORE INSERT ON business_days WHEN NEW.day IS NOT (SELECT business_date FROM hotel)
BEGIN
  SELECT RAISE(ABORT, 'only the open day is closed');
END;
CREATE TRIGGER business_days_balance BEFORE INSERT ON business_days
WHEN EXISTS (SELECT 1 FROM journal_lines WHERE day = NEW.day GROUP BY part HAVING sum(debit_kobo) <> sum(credit_kobo))
BEGIN
  SELECT RAISE(ABORT, 'the journal of a day must balance');
END;
CREATE TRIGGER hotel_next_day BEFORE UPDATE OF business_date ON hotel
WHEN OLD.set_up_at IS NOT NULL AND OLD.business_date IS NOT NULL
  AND (NEW.business_date IS NOT date(OLD.business_date, '+1 day') OR NOT EXISTS (SELECT 1 FROM business_days WHERE day = OLD.business_date))
BEGIN
  SELECT RAISE(ABORT, 'only closing a day opens the next');
END;

-- Nothing is added to a closed day, or changed in one.
CREATE TRIGGER journal_lines_open_day BEFORE INSERT ON journal_lines WHEN EXISTS (SELECT 1 FROM business_days WHERE day = NEW.day)
BEGIN
  SELECT RAISE(ABORT, 'that day is closed');
END;
CREATE TRIGGER folio_entries_open_day BEFORE INSERT ON folio_entries WHEN NEW.business_date < (SELECT business_date FROM hotel)
BEGIN
  SELECT RAISE(ABORT, 'that day is closed');
END;
CREATE TRIGGER payments_open_day BEFORE INSERT ON payments WHEN NEW.business_date < (SELECT business_date FROM hotel)
BEGIN
  SELECT RAISE(ABORT, 'that day is closed');
END;
CREATE TRIGGER payment_allocations_open_day BEFORE INSERT ON payment_allocations WHEN coalesce(NEW.business_date, '') < (SELECT business_date FROM hotel)
BEGIN
  SELECT RAISE(ABORT, 'that day is closed');
END;
CREATE TRIGGER refunds_paid_open_day BEFORE INSERT ON refunds WHEN NEW.business_date < (SELECT business_date FROM hotel)
BEGIN
  SELECT RAISE(ABORT, 'that day is closed');
END;
CREATE TRIGGER refunds_open_day BEFORE UPDATE OF business_date ON refunds WHEN NEW.business_date < (SELECT business_date FROM hotel)
BEGIN
  SELECT RAISE(ABORT, 'that day is closed');
END;
CREATE TRIGGER business_days_no_update BEFORE UPDATE ON business_days
BEGIN
  SELECT RAISE(ABORT, 'business_days is only added to');
END;
CREATE TRIGGER business_days_no_delete BEFORE DELETE ON business_days
BEGIN
  SELECT RAISE(ABORT, 'business_days is only added to');
END;
CREATE TRIGGER journal_lines_no_update BEFORE UPDATE ON journal_lines
BEGIN
  SELECT RAISE(ABORT, 'journal_lines is only added to');
END;
CREATE TRIGGER journal_lines_no_delete BEFORE DELETE ON journal_lines
BEGIN
  SELECT RAISE(ABORT, 'journal_lines is only added to');
END;
