-- Finance: what companies owe and by when, tax that they withhold, credit notes, write-offs, and the codes of the accountant.

INSERT INTO counters (name, last) VALUES ('credit note', 0);
ALTER TABLE number_series ADD COLUMN last_credit_note TEXT;

-- How many days after an invoice a company has to pay it.
ALTER TABLE accounts ADD COLUMN terms_days INTEGER NOT NULL DEFAULT 30 CHECK (terms_days BETWEEN 0 AND 365);

-- Since 2025 companies withhold 2% for services that have no rate of their own (S.I. 34 of 2024). It is only what a screen suggests.
INSERT OR IGNORE INTO tax_codes (id, kind, from_day, rate_bp, created_at) VALUES ('withholding-2025', 'withholding', '2025-01-01', 200, 0);

-- The table again, with one kind more: a write-off.
CREATE TABLE folio_entries_new (
  id            TEXT    PRIMARY KEY,
  folio_id      TEXT    NOT NULL REFERENCES folios (id),
  -- Whose stay it is for, whoever pays. Empty for a group's own charge, such as a hall.
  booking_id    TEXT    REFERENCES bookings (id),
  kind          TEXT    NOT NULL CHECK (kind IN ('room', 'extra', 'charge', 'cancellation fee', 'no-show fee', 'discount', 'write-off', 'vat')),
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
INSERT INTO folio_entries_new (id, folio_id, booking_id, kind, category, description, night, quantity, of_entry_id, answers_id, moved_from_id,
                               amount_kobo, business_date, created_at, created_by)
SELECT id, folio_id, booking_id, kind, category, description, night, quantity, of_entry_id, answers_id, moved_from_id,
       amount_kobo, business_date, created_at, created_by FROM folio_entries ORDER BY rowid;
DROP TABLE folio_entries;
ALTER TABLE folio_entries_new RENAME TO folio_entries;
CREATE INDEX folio_entries_folio ON folio_entries (folio_id);
CREATE INDEX folio_entries_booking ON folio_entries (booking_id);
CREATE INDEX folio_entries_tax ON folio_entries (of_entry_id) WHERE of_entry_id IS NOT NULL;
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
CREATE INDEX folio_entries_day ON folio_entries (business_date);
CREATE TRIGGER folio_entries_open_day BEFORE INSERT ON folio_entries WHEN NEW.business_date < (SELECT business_date FROM hotel)
BEGIN
  SELECT RAISE(ABORT, 'that day is closed');
END;

-- The table again, with credit notes, and with receipts for a company's account, which may pay many bills.
CREATE TABLE documents_new (
  id            TEXT    PRIMARY KEY,
  kind          TEXT    NOT NULL CHECK (kind IN ('receipt', 'invoice', 'credit note')),
  n             INTEGER NOT NULL,
  number        TEXT    NOT NULL UNIQUE,
  folio_id      TEXT    REFERENCES folios (id),
  -- Instead of a bill.
  account_id    TEXT    REFERENCES accounts (id),
  -- The invoice that a credit note takes lines off.
  credits_id    TEXT    REFERENCES documents (id),
  total_kobo    INTEGER NOT NULL,
  content       TEXT    NOT NULL,
  business_date TEXT    NOT NULL,
  created_at    INTEGER NOT NULL,
  created_by    TEXT    NOT NULL REFERENCES staff (id),
  UNIQUE (kind, n),
  CHECK ((folio_id IS NULL) <> (account_id IS NULL)),
  CHECK (account_id IS NULL OR kind = 'receipt'),
  CHECK ((credits_id IS NOT NULL) = (kind = 'credit note'))
);
INSERT INTO documents_new (id, kind, n, number, folio_id, total_kobo, content, business_date, created_at, created_by)
SELECT id, kind, n, number, folio_id, total_kobo, content, business_date, created_at, created_by FROM documents ORDER BY rowid;
DROP TABLE documents;
ALTER TABLE documents_new RENAME TO documents;
CREATE INDEX documents_folio ON documents (folio_id);
CREATE INDEX documents_credits ON documents (credits_id) WHERE credits_id IS NOT NULL;
CREATE TRIGGER documents_in_order BEFORE INSERT ON documents
WHEN NEW.n <> 1 + coalesce((SELECT max(n) FROM documents WHERE kind = NEW.kind), 0)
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
CREATE TRIGGER documents_open_day BEFORE INSERT ON documents WHEN NEW.business_date < (SELECT business_date FROM hotel)
BEGIN
  SELECT RAISE(ABORT, 'that day is closed');
END;
CREATE TRIGGER documents_credit_within BEFORE INSERT ON documents
WHEN NEW.credits_id IS NOT NULL
  AND NEW.total_kobo + coalesce((SELECT sum(total_kobo) FROM documents WHERE credits_id = NEW.credits_id), 0)
      > (SELECT total_kobo FROM documents WHERE id = NEW.credits_id AND kind = 'invoice')
BEGIN
  SELECT RAISE(ABORT, 'an invoice is credited for at most its total');
END;

-- The lines of each invoice. A credit note takes lines off it, once, and then they can go on another.
CREATE TABLE invoice_entries_new (
  invoice_id     TEXT NOT NULL REFERENCES documents (id),
  entry_id       TEXT NOT NULL REFERENCES folio_entries (id),
  -- Empty while the line is still on the invoice.
  credit_note_id TEXT REFERENCES documents (id),
  PRIMARY KEY (invoice_id, entry_id)
) WITHOUT ROWID;
INSERT INTO invoice_entries_new (invoice_id, entry_id) SELECT invoice_id, entry_id FROM invoice_entries;
DROP TABLE invoice_entries;
ALTER TABLE invoice_entries_new RENAME TO invoice_entries;
CREATE INDEX invoice_entries_entry ON invoice_entries (entry_id);
CREATE UNIQUE INDEX invoice_entries_one_invoice ON invoice_entries (entry_id) WHERE credit_note_id IS NULL;
CREATE INDEX invoice_entries_credit ON invoice_entries (credit_note_id) WHERE credit_note_id IS NOT NULL;
-- What a document says is complete when it is made, so it never gets a line more.
CREATE TRIGGER invoice_entries_as_printed BEFORE INSERT ON invoice_entries
WHEN (SELECT count(*) FROM invoice_entries WHERE invoice_id = NEW.invoice_id)
  >= coalesce((SELECT json_array_length(content, '$.lines') FROM documents WHERE id = NEW.invoice_id AND kind = 'invoice'), 0)
BEGIN
  SELECT RAISE(ABORT, 'a document has only the lines that it was made with');
END;
CREATE TRIGGER invoice_entries_as_credited BEFORE UPDATE ON invoice_entries
WHEN (SELECT count(*) FROM invoice_entries WHERE credit_note_id = NEW.credit_note_id) >= (SELECT json_array_length(content, '$.lines') FROM documents WHERE id = NEW.credit_note_id)
BEGIN
  SELECT RAISE(ABORT, 'a document has only the lines that it was made with');
END;
CREATE TRIGGER invoice_entries_credited_once BEFORE UPDATE ON invoice_entries
WHEN OLD.credit_note_id IS NOT NULL OR NEW.credit_note_id IS NULL OR NEW.invoice_id <> OLD.invoice_id OR NEW.entry_id <> OLD.entry_id
  OR NOT EXISTS (SELECT 1 FROM documents WHERE id = NEW.credit_note_id AND credits_id = OLD.invoice_id)
BEGIN
  SELECT RAISE(ABORT, 'invoice_entries is only added to, and its credit note takes a line off once');
END;
CREATE TRIGGER invoice_entries_no_delete BEFORE DELETE ON invoice_entries
BEGIN
  SELECT RAISE(ABORT, 'invoice_entries is only added to');
END;

-- What a company gave for tax that it withheld. Its amount can be put right while nothing is settled with it.
CREATE TABLE tax_certificates (
  id          TEXT    PRIMARY KEY,
  account_id  TEXT    NOT NULL REFERENCES accounts (id),
  number      TEXT    NOT NULL,
  -- Capitals and digits only, so the same one is known again however it is typed.
  number_key  TEXT    NOT NULL,
  amount_kobo INTEGER NOT NULL CHECK (amount_kobo > 0),
  version     INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL,
  created_by  TEXT    NOT NULL REFERENCES staff (id),
  UNIQUE (account_id, number_key)
);

-- The table again, with one way to settle more: tax that a company withheld, with the number of its certificate.
DROP TRIGGER payment_allocations_within;
CREATE TABLE payments_new (
  id            TEXT    PRIMARY KEY,
  amount_kobo   INTEGER NOT NULL CHECK (amount_kobo > 0),
  method        TEXT    NOT NULL CHECK (method IN ('cash', 'card', 'transfer', 'tax withheld')),
  reference     TEXT    NOT NULL,
  business_date TEXT    NOT NULL,
  created_at    INTEGER NOT NULL,
  created_by    TEXT    NOT NULL REFERENCES staff (id),
  -- One receipt may cover part cash and part card. Empty only for money taken before there were receipts.
  receipt_id    TEXT    REFERENCES documents (id),
  certificate_id TEXT   REFERENCES tax_certificates (id),
  CHECK ((certificate_id IS NOT NULL) = (method = 'tax withheld'))
);
INSERT INTO payments_new (id, amount_kobo, method, reference, business_date, created_at, created_by, receipt_id)
SELECT id, amount_kobo, method, reference, business_date, created_at, created_by, receipt_id FROM payments ORDER BY rowid;
DROP TABLE payments;
ALTER TABLE payments_new RENAME TO payments;
CREATE INDEX payments_receipt ON payments (receipt_id);
CREATE INDEX payments_day ON payments (business_date);
CREATE INDEX payments_certificate ON payments (certificate_id) WHERE certificate_id IS NOT NULL;
CREATE TRIGGER tax_certificates_in_use BEFORE UPDATE ON tax_certificates
WHEN (SELECT coalesce(sum(a.amount_kobo), 0) FROM payment_allocations a JOIN payments p ON p.id = a.payment_id WHERE p.certificate_id = OLD.id) > 0
BEGIN
  SELECT RAISE(ABORT, 'a certificate that settled something never changes');
END;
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
CREATE TRIGGER payments_open_day BEFORE INSERT ON payments WHEN NEW.business_date < (SELECT business_date FROM hotel)
BEGIN
  SELECT RAISE(ABORT, 'that day is closed');
END;
-- Tax withheld that was entered by mistake. It is off the bill, and like a refund that part can never be on one again.
ALTER TABLE payment_allocations ADD COLUMN taken_back_id TEXT REFERENCES approvals (id) CHECK (taken_back_id IS NULL OR (amount_kobo < 0 AND refund_id IS NULL));
CREATE TRIGGER payment_allocations_certificate BEFORE INSERT ON payment_allocations
WHEN NEW.amount_kobo > 0 AND NEW.amount_kobo + coalesce((
    SELECT sum(a.amount_kobo) FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
    WHERE p.certificate_id = (SELECT certificate_id FROM payments WHERE id = NEW.payment_id)), 0)
  > (SELECT c.amount_kobo FROM tax_certificates c JOIN payments p ON p.certificate_id = c.id WHERE p.id = NEW.payment_id)
BEGIN
  SELECT RAISE(ABORT, 'a certificate settles at most its amount');
END;
CREATE TRIGGER payment_allocations_within BEFORE INSERT ON payment_allocations
WHEN (NEW.refund_id IS NULL AND NEW.taken_back_id IS NULL
      AND NEW.amount_kobo + coalesce((SELECT sum(amount_kobo) FROM payment_allocations WHERE payment_id = NEW.payment_id AND refund_id IS NULL AND taken_back_id IS NULL), 0)
          > (SELECT amount_kobo FROM payments WHERE id = NEW.payment_id))
  OR NEW.amount_kobo + coalesce((SELECT sum(amount_kobo) FROM payment_allocations WHERE payment_id = NEW.payment_id AND folio_id = NEW.folio_id), 0) < 0
BEGIN
  SELECT RAISE(ABORT, 'a payment is given out once');
END;

-- The code that each account of the journal has in the hotel's own books.
CREATE TABLE gl_accounts (
  account TEXT    PRIMARY KEY,
  code    TEXT    NOT NULL UNIQUE,
  version INTEGER NOT NULL DEFAULT 1
) WITHOUT ROWID;
INSERT INTO gl_accounts (account, code) VALUES
  ('cash', '1100'), ('card', '1110'), ('bank', '1120'), ('guestLedger', '1200'), ('companies', '1210'), ('withholdingTax', '1300'),
  ('advanceDeposits', '2100'), ('refundsToPay', '2110'), ('vat', '2310'),
  ('rooms', '4100'), ('restaurant', '4200'), ('bar', '4300'), ('laundry', '4400'), ('cancellations', '4500'), ('other', '4900'), ('discounts', '4950'),
  ('writeOffs', '6100');

-- Who took which days to the accountant's program, so nobody brings them in twice without knowing.
CREATE TABLE journal_exports (
  id         TEXT    PRIMARY KEY,
  from_day   TEXT    NOT NULL,
  until_day  TEXT    NOT NULL CHECK (until_day >= from_day),
  lines      INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  created_by TEXT    NOT NULL REFERENCES staff (id)
);
CREATE TRIGGER journal_exports_no_update BEFORE UPDATE ON journal_exports
BEGIN
  SELECT RAISE(ABORT, 'journal_exports is only added to');
END;
CREATE TRIGGER journal_exports_no_delete BEFORE DELETE ON journal_exports
BEGIN
  SELECT RAISE(ABORT, 'journal_exports is only added to');
END;
