-- Bills: who pays, every charge as an entry with its tax, moves from one bill to another, receipts and invoices.

INSERT INTO counters (name, last) VALUES ('receipt', 0), ('invoice', 0), ('account', 0);

-- Companies the hotel bills later.
CREATE TABLE accounts (
  id                TEXT    PRIMARY KEY,
  number            TEXT    NOT NULL UNIQUE,
  name              TEXT    NOT NULL,
  -- Small letters and single spaces, so one company has one account.
  name_key          TEXT    NOT NULL UNIQUE,
  -- Who gets the bill, in the hotel's own words.
  contact           TEXT    NOT NULL,
  address           TEXT    NOT NULL,
  tin               TEXT    NOT NULL,
  -- The most it may owe at one time, with the nights still to come.
  credit_limit_kobo INTEGER NOT NULL CHECK (credit_limit_kobo > 0),
  version           INTEGER NOT NULL DEFAULT 1,
  created_at        INTEGER NOT NULL,
  created_by        TEXT    NOT NULL REFERENCES staff (id),
  updated_at        INTEGER NOT NULL
);

-- Who pays. Empty: the guest, or for a group's folio the group. A booking has one folio of its own, and one for
-- each purchase order of a company.
ALTER TABLE folios ADD COLUMN account_id TEXT REFERENCES accounts (id) CHECK (account_id IS NULL OR booking_id IS NOT NULL);
-- The company's purchase order.
ALTER TABLE folios ADD COLUMN reference TEXT NOT NULL DEFAULT '';
DROP INDEX folios_booking;
DROP INDEX folios_group;
CREATE UNIQUE INDEX folios_booking ON folios (booking_id, coalesce(account_id, ''), reference) WHERE booking_id IS NOT NULL;
CREATE UNIQUE INDEX folios_group ON folios (group_id) WHERE group_id IS NOT NULL;
CREATE INDEX folios_account ON folios (account_id) WHERE account_id IS NOT NULL;
-- Who owes a bill never changes. Its lines go to another bill instead.
CREATE TRIGGER folios_no_update BEFORE UPDATE ON folios
BEGIN
  SELECT RAISE(ABORT, 'folios is only added to');
END;
CREATE TRIGGER folios_no_delete BEFORE DELETE ON folios
BEGIN
  SELECT RAISE(ABORT, 'folios is only added to');
END;

-- The bill a night goes on. Empty: the booking's own, so a night can never be on no bill.
ALTER TABLE room_nights ADD COLUMN bill_folio_id TEXT REFERENCES folios (id);
CREATE INDEX room_nights_bill ON room_nights (bill_folio_id) WHERE bill_folio_id IS NOT NULL;
UPDATE room_nights SET bill_folio_id = (
  SELECT f.id FROM bookings b
    JOIN groups g ON g.id = b.group_id AND g.rooms_paid_by = 'group'
    JOIN group_rooms p ON p.group_id = g.id AND p.night = room_nights.night
    JOIN folios f ON f.group_id = g.id
  WHERE b.id = room_nights.booking_id AND p.room_type_id = b.room_type_id
    -- After the release, a new guest of the group paid for themselves.
    AND (p.released_at IS NULL OR b.created_at <= p.released_at))
WHERE charge = 'planned';

ALTER TABLE booking_extras ADD COLUMN bill_folio_id TEXT REFERENCES folios (id);
ALTER TABLE booking_extras ADD COLUMN charge TEXT NOT NULL DEFAULT 'planned' CHECK (charge IN ('planned', 'posted', 'dropped'));
CREATE INDEX booking_extras_bill ON booking_extras (bill_folio_id) WHERE bill_folio_id IS NOT NULL;
UPDATE booking_extras SET charge = 'dropped' WHERE booking_id IN (SELECT id FROM bookings WHERE status IN ('cancelled', 'no show'));

-- With late_rate_kobo: who owes the late fee, whoever pays for the nights later. Empty: the guest.
ALTER TABLE bookings ADD COLUMN late_folio_id TEXT REFERENCES folios (id);
UPDATE bookings SET late_folio_id = (SELECT bill_folio_id FROM room_nights WHERE booking_id = bookings.id AND charge = 'planned' ORDER BY night LIMIT 1)
WHERE late_rate_kobo IS NOT NULL;
-- The fee on the bill of a group or company, which pays all of it.
ALTER TABLE booking_endings ADD COLUMN billed_kobo INTEGER NOT NULL DEFAULT 0 CHECK (billed_kobo >= 0);

CREATE TABLE folio_entries_new (
  id            TEXT    PRIMARY KEY,
  folio_id      TEXT    NOT NULL REFERENCES folios (id),
  -- Whose stay it is for, whoever pays. Empty for a group's own charge, such as a hall.
  booking_id    TEXT    REFERENCES bookings (id),
  kind          TEXT    NOT NULL CHECK (kind IN ('room', 'extra', 'charge', 'cancellation fee', 'no-show fee', 'vat')),
  -- Of a charge: Restaurant, Laundry and so on.
  category      TEXT    NOT NULL,
  description   TEXT    NOT NULL,
  -- Of a room.
  night         TEXT,
  quantity      INTEGER NOT NULL CHECK (quantity > 0),
  -- For tax: the entry it is the tax of.
  of_entry_id   TEXT    REFERENCES folio_entries (id),
  -- The entry of the same folio that this one takes off. Together they are zero.
  answers_id    TEXT    REFERENCES folio_entries (id),
  -- The entry this one came from, on another folio.
  moved_from_id TEXT    REFERENCES folio_entries (id),
  -- Before tax, except of a tax entry.
  amount_kobo   INTEGER NOT NULL,
  business_date TEXT    NOT NULL,
  created_at    INTEGER NOT NULL,
  created_by    TEXT    NOT NULL REFERENCES staff (id),
  CHECK ((kind = 'vat') = (of_entry_id IS NOT NULL)),
  CHECK ((kind = 'room') = (night IS NOT NULL)),
  CHECK (answers_id IS NULL OR moved_from_id IS NULL)
);
INSERT INTO folio_entries_new (id, folio_id, booking_id, kind, category, description, quantity, of_entry_id, amount_kobo, business_date, created_at, created_by)
SELECT e.id, e.folio_id, f.booking_id, e.kind, '', '', 1, e.of_entry_id, e.amount_kobo, e.business_date, e.created_at, e.created_by
FROM folio_entries e JOIN folios f ON f.id = e.folio_id ORDER BY e.rowid;
DROP TABLE folio_entries;
ALTER TABLE folio_entries_new RENAME TO folio_entries;
CREATE INDEX folio_entries_folio ON folio_entries (folio_id);
CREATE INDEX folio_entries_booking ON folio_entries (booking_id);
CREATE INDEX folio_entries_tax ON folio_entries (of_entry_id) WHERE of_entry_id IS NOT NULL;
-- So nothing is taken off, or moved, twice.
CREATE UNIQUE INDEX folio_entries_answer ON folio_entries (answers_id) WHERE answers_id IS NOT NULL;
CREATE UNIQUE INDEX folio_entries_moved ON folio_entries (moved_from_id) WHERE moved_from_id IS NOT NULL;

CREATE TRIGGER folio_entries_answer_exactly BEFORE INSERT ON folio_entries
WHEN NEW.answers_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM folio_entries e WHERE e.id = NEW.answers_id AND e.folio_id = NEW.folio_id AND e.kind = NEW.kind
    AND e.answers_id IS NULL AND e.amount_kobo = -NEW.amount_kobo)
BEGIN
  SELECT RAISE(ABORT, 'an entry is answered by the same amount on the same folio');
END;
CREATE TRIGGER folio_entries_no_update BEFORE UPDATE ON folio_entries
BEGIN
  SELECT RAISE(ABORT, 'folio_entries is only added to');
END;
CREATE TRIGGER folio_entries_no_delete BEFORE DELETE ON folio_entries
BEGIN
  SELECT RAISE(ABORT, 'folio_entries is only added to');
END;

-- Receipts and invoices as they were handed over. The content holds the hotel's details, the tax and the totals of
-- that moment, so a copy printed later is the same.
CREATE TABLE documents (
  id            TEXT    PRIMARY KEY,
  kind          TEXT    NOT NULL CHECK (kind IN ('receipt', 'invoice')),
  n             INTEGER NOT NULL,
  number        TEXT    NOT NULL UNIQUE,
  folio_id      TEXT    NOT NULL REFERENCES folios (id),
  total_kobo    INTEGER NOT NULL,
  content       TEXT    NOT NULL,
  business_date TEXT    NOT NULL,
  created_at    INTEGER NOT NULL,
  created_by    TEXT    NOT NULL REFERENCES staff (id),
  UNIQUE (kind, n)
);
CREATE INDEX documents_folio ON documents (folio_id);

-- Numbers that no document has, and why. Only a restore from a backup makes one (Part 11).
CREATE TABLE number_gaps (
  kind       TEXT    NOT NULL CHECK (kind IN ('receipt', 'invoice')),
  first      INTEGER NOT NULL,
  last       INTEGER NOT NULL CHECK (last >= first),
  reason     TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  created_by TEXT    NOT NULL REFERENCES staff (id),
  PRIMARY KEY (kind, first)
) WITHOUT ROWID;

CREATE TRIGGER documents_in_order BEFORE INSERT ON documents
WHEN NEW.n <> 1 + max(
  coalesce((SELECT max(n) FROM documents WHERE kind = NEW.kind), 0),
  coalesce((SELECT max(last) FROM number_gaps WHERE kind = NEW.kind), 0))
BEGIN
  SELECT RAISE(ABORT, 'a document number was skipped or used twice');
END;
CREATE TRIGGER documents_no_update BEFORE UPDATE ON documents
BEGIN
  SELECT RAISE(ABORT, 'documents is only added to');
END;
CREATE TRIGGER documents_no_delete BEFORE DELETE ON documents
BEGIN
  SELECT RAISE(ABORT, 'documents is only added to');
END;
CREATE TRIGGER number_gaps_no_update BEFORE UPDATE ON number_gaps
BEGIN
  SELECT RAISE(ABORT, 'number_gaps is only added to');
END;
CREATE TRIGGER number_gaps_no_delete BEFORE DELETE ON number_gaps
BEGIN
  SELECT RAISE(ABORT, 'number_gaps is only added to');
END;

-- An entry is on one invoice at most.
CREATE TABLE invoice_entries (
  entry_id   TEXT PRIMARY KEY REFERENCES folio_entries (id),
  invoice_id TEXT NOT NULL REFERENCES documents (id)
) WITHOUT ROWID;
CREATE TRIGGER invoice_entries_no_update BEFORE UPDATE ON invoice_entries
BEGIN
  SELECT RAISE(ABORT, 'invoice_entries is only added to');
END;
CREATE TRIGGER invoice_entries_no_delete BEFORE DELETE ON invoice_entries
BEGIN
  SELECT RAISE(ABORT, 'invoice_entries is only added to');
END;

-- One receipt may cover part cash and part card. Empty only for money taken before there were receipts.
ALTER TABLE payments ADD COLUMN receipt_id TEXT REFERENCES documents (id);
CREATE INDEX payments_receipt ON payments (receipt_id);
CREATE TRIGGER payments_have_a_receipt BEFORE INSERT ON payments WHEN NEW.receipt_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'a payment needs a receipt');
END;
CREATE TRIGGER payments_no_update BEFORE UPDATE ON payments
BEGIN
  SELECT RAISE(ABORT, 'payments is only added to');
END;
CREATE TRIGGER payments_no_delete BEFORE DELETE ON payments
BEGIN
  SELECT RAISE(ABORT, 'payments is only added to');
END;

-- The bills a payment is for. Money goes from one bill to another as two rows, less here and more there.
CREATE TABLE payment_allocations_new (
  id          TEXT    PRIMARY KEY,
  payment_id  TEXT    NOT NULL REFERENCES payments (id),
  folio_id    TEXT    NOT NULL REFERENCES folios (id),
  amount_kobo INTEGER NOT NULL CHECK (amount_kobo <> 0),
  created_at  INTEGER NOT NULL,
  created_by  TEXT    NOT NULL REFERENCES staff (id)
);
INSERT INTO payment_allocations_new (id, payment_id, folio_id, amount_kobo, created_at, created_by)
SELECT p.id, p.id, a.folio_id, a.amount_kobo, p.created_at, p.created_by
FROM payment_allocations a JOIN payments p ON p.id = a.payment_id ORDER BY p.rowid;
DROP TABLE payment_allocations;
ALTER TABLE payment_allocations_new RENAME TO payment_allocations;
CREATE INDEX payment_allocations_folio ON payment_allocations (folio_id);
CREATE INDEX payment_allocations_payment ON payment_allocations (payment_id);
CREATE TRIGGER payment_allocations_within BEFORE INSERT ON payment_allocations
WHEN NEW.amount_kobo + coalesce((SELECT sum(amount_kobo) FROM payment_allocations WHERE payment_id = NEW.payment_id), 0)
     > (SELECT amount_kobo FROM payments WHERE id = NEW.payment_id)
  OR NEW.amount_kobo + coalesce((SELECT sum(amount_kobo) FROM payment_allocations WHERE payment_id = NEW.payment_id AND folio_id = NEW.folio_id), 0) < 0
BEGIN
  SELECT RAISE(ABORT, 'a payment is given out once');
END;
CREATE TRIGGER payment_allocations_no_update BEFORE UPDATE ON payment_allocations
BEGIN
  SELECT RAISE(ABORT, 'payment_allocations is only added to');
END;
CREATE TRIGGER payment_allocations_no_delete BEFORE DELETE ON payment_allocations
BEGIN
  SELECT RAISE(ABORT, 'payment_allocations is only added to');
END;
