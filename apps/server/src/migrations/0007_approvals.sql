-- Discounts, voids, refunds and agreed rates, and the person who says yes to them.

INSERT INTO counters (name, last) VALUES ('approval', 0), ('refund', 0);

-- Everyone who gave a person a password, by making the account or by a reset, in order. Until the person chooses their
-- own, that someone could sign in as them. Choosing one adds no row: nobody knows who chose. The owner's reset code
-- does, with nobody in given_by.
CREATE TABLE password_givers (
  n         INTEGER PRIMARY KEY,
  person_id TEXT    NOT NULL REFERENCES staff (id) ON DELETE CASCADE,
  given_by  TEXT,
  at        INTEGER NOT NULL,
  -- They made the account.
  is_new    INTEGER NOT NULL CHECK (is_new IN (0, 1))
);
CREATE INDEX password_givers_person ON password_givers (person_id, n);
INSERT INTO password_givers (person_id, given_by, at, is_new)
SELECT person_id, given_by, at, is_new FROM (
  SELECT s.id AS person_id, s.created_by AS given_by, s.created_at AS at, 1 AS is_new, 0 AS n FROM staff s JOIN users u ON u.person_id = s.id
  UNION ALL
  SELECT record_id, CASE command WHEN 'people.resetPassword' THEN person_id END, at, 0, n FROM audit_log
  WHERE command IN ('people.resetPassword', 'people.useResetCode') AND record_id IN (SELECT person_id FROM users))
ORDER BY at, is_new DESC, n;

-- Who decides for a department. Hotel managers always can, so they are not in it.
CREATE TABLE department_approvers (
  department TEXT NOT NULL,
  -- 'role': everyone with it. 'person': one person.
  kind       TEXT NOT NULL CHECK (kind IN ('role', 'person')),
  id         TEXT NOT NULL,
  PRIMARY KEY (department, kind, id)
) WITHOUT ROWID;

CREATE TABLE approvals (
  id          TEXT    PRIMARY KEY,
  number      TEXT    NOT NULL UNIQUE,
  kind        TEXT    NOT NULL,
  -- What runs when someone says yes: a command by its name, with the input that was asked for.
  command     TEXT    NOT NULL,
  input       TEXT    NOT NULL,
  -- What it is about. Asking for the same again takes the place of the request that still waits.
  subject     TEXT    NOT NULL,
  department  TEXT    NOT NULL,
  folio_id    TEXT    NOT NULL REFERENCES folios (id),
  amount_kobo INTEGER NOT NULL,
  detail      TEXT    NOT NULL,
  reason      TEXT    NOT NULL,
  asked_at    INTEGER NOT NULL,
  asked_by    TEXT    NOT NULL REFERENCES staff (id),
  status      TEXT    NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'approved', 'declined', 'too late', 'replaced')),
  decided_at  INTEGER,
  decided_by  TEXT    REFERENCES staff (id),
  note        TEXT    NOT NULL DEFAULT '',
  CHECK ((status IN ('waiting', 'replaced')) = (decided_by IS NULL)),
  CHECK (decided_by <> asked_by)
);
CREATE UNIQUE INDEX approvals_waiting ON approvals (command, subject) WHERE status = 'waiting';
CREATE INDEX approvals_folio ON approvals (folio_id);
CREATE TRIGGER approvals_decided_once BEFORE UPDATE ON approvals WHEN OLD.status <> 'waiting'
BEGIN
  SELECT RAISE(ABORT, 'a request is decided once');
END;
CREATE TRIGGER approvals_same_request BEFORE UPDATE OF id, number, kind, command, input, subject, department, folio_id, amount_kobo, detail, reason, asked_at, asked_by ON approvals
BEGIN
  SELECT RAISE(ABORT, 'what was asked never changes');
END;
CREATE TRIGGER approvals_no_delete BEFORE DELETE ON approvals
BEGIN
  SELECT RAISE(ABORT, 'approvals is only added to');
END;

-- The table again, with one kind more: a discount.
CREATE TABLE folio_entries_new (
  id            TEXT    PRIMARY KEY,
  folio_id      TEXT    NOT NULL REFERENCES folios (id),
  -- Whose stay it is for, whoever pays. Empty for a group's own charge, such as a hall.
  booking_id    TEXT    REFERENCES bookings (id),
  kind          TEXT    NOT NULL CHECK (kind IN ('room', 'extra', 'charge', 'cancellation fee', 'no-show fee', 'discount', 'vat')),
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

-- What was taken off a stay: each discount, and each entry that voids another. The desk's limit counts them.
CREATE TABLE reductions (
  entry_id    TEXT    PRIMARY KEY REFERENCES folio_entries (id),
  -- With VAT. Below zero when a discount was taken back.
  amount_kobo INTEGER NOT NULL,
  reason      TEXT    NOT NULL,
  -- Empty when it was within the desk's limit.
  approval_id TEXT    REFERENCES approvals (id)
) WITHOUT ROWID;
CREATE TRIGGER reductions_no_update BEFORE UPDATE ON reductions
BEGIN
  SELECT RAISE(ABORT, 'reductions is only added to');
END;
CREATE TRIGGER reductions_no_delete BEFORE DELETE ON reductions
BEGIN
  SELECT RAISE(ABORT, 'reductions is only added to');
END;

-- Money to give back. It leaves the bill when it is approved, so nobody can spend it or give it back twice.
CREATE TABLE refunds (
  id             TEXT    PRIMARY KEY,
  number         TEXT    NOT NULL UNIQUE,
  approval_id    TEXT    NOT NULL REFERENCES approvals (id),
  folio_id       TEXT    NOT NULL REFERENCES folios (id),
  amount_kobo    INTEGER NOT NULL CHECK (amount_kobo > 0),
  -- The way it was paid.
  method         TEXT    NOT NULL CHECK (method IN ('cash', 'card', 'transfer')),
  created_at     INTEGER NOT NULL,
  -- Empty until it is handed over.
  paid_at        INTEGER,
  paid_by        TEXT    REFERENCES staff (id),
  paid_method    TEXT    CHECK (paid_method IN (method, 'transfer')),
  paid_reference TEXT    NOT NULL DEFAULT '',
  -- The day in the books on which the money left.
  business_date  TEXT,
  UNIQUE (approval_id, method),
  CHECK ((paid_at IS NULL) = (paid_by IS NULL) AND (paid_at IS NULL) = (paid_method IS NULL) AND (paid_at IS NULL) = (business_date IS NULL))
);
CREATE INDEX refunds_folio ON refunds (folio_id);
CREATE INDEX refunds_to_pay ON refunds (created_at) WHERE paid_at IS NULL;
CREATE TRIGGER refunds_paid_once BEFORE UPDATE ON refunds WHEN OLD.paid_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'a refund is paid once');
END;
CREATE TRIGGER refunds_same_refund BEFORE UPDATE OF id, number, approval_id, folio_id, amount_kobo, method, created_at ON refunds
BEGIN
  SELECT RAISE(ABORT, 'a refund never changes');
END;
CREATE TRIGGER refunds_no_delete BEFORE DELETE ON refunds
BEGIN
  SELECT RAISE(ABORT, 'refunds is only added to');
END;

-- A part of a payment that was given back. It is off the bill, and can never be on one again.
ALTER TABLE payment_allocations ADD COLUMN refund_id TEXT REFERENCES refunds (id) CHECK (refund_id IS NULL OR amount_kobo < 0);
DROP TRIGGER payment_allocations_within;
CREATE TRIGGER payment_allocations_within BEFORE INSERT ON payment_allocations
WHEN (NEW.refund_id IS NULL
      AND NEW.amount_kobo + coalesce((SELECT sum(amount_kobo) FROM payment_allocations WHERE payment_id = NEW.payment_id AND refund_id IS NULL), 0)
          > (SELECT amount_kobo FROM payments WHERE id = NEW.payment_id))
  OR NEW.amount_kobo + coalesce((SELECT sum(amount_kobo) FROM payment_allocations WHERE payment_id = NEW.payment_id AND folio_id = NEW.folio_id), 0) < 0
BEGIN
  SELECT RAISE(ABORT, 'a payment is given out once');
END;
