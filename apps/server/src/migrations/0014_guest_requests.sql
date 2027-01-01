-- What guests ask for, and what they leave behind.

INSERT INTO counters (name, last) VALUES ('request', 0), ('found item', 0);

CREATE TABLE guest_requests (
  id         TEXT    PRIMARY KEY,
  number     TEXT    NOT NULL UNIQUE,
  booking_id TEXT    NOT NULL REFERENCES bookings (id),
  kind       TEXT    NOT NULL,
  department TEXT    NOT NULL CHECK (department IN ('front-office', 'housekeeping')),
  quantity   INTEGER NOT NULL CHECK (quantity > 0),
  note       TEXT    NOT NULL,
  asked_at   INTEGER NOT NULL,
  asked_by   TEXT    NOT NULL REFERENCES staff (id),
  due_at     INTEGER NOT NULL,
  -- The guest gave the time. Otherwise it is only when the request is late.
  has_time   INTEGER NOT NULL CHECK (has_time IN (0, 1)),
  state      TEXT    NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'taken', 'done', 'not done')),
  taken_by   TEXT    REFERENCES staff (id),
  -- When the screens were told that a wake-up call is due, and that it is missed.
  told_at    INTEGER,
  missed_at  INTEGER,
  version    INTEGER NOT NULL DEFAULT 1,
  CHECK (kind <> 'wake-up' OR has_time = 1),
  CHECK (state <> 'taken' OR taken_by IS NOT NULL)
);
CREATE INDEX guest_requests_booking ON guest_requests (booking_id);
CREATE INDEX guest_requests_open ON guest_requests (due_at) WHERE state IN ('open', 'taken');
CREATE TRIGGER guest_requests_closed BEFORE UPDATE ON guest_requests WHEN OLD.state IN ('done', 'not done')
BEGIN
  SELECT RAISE(ABORT, 'a closed request never changes');
END;
CREATE TRIGGER guest_requests_same BEFORE UPDATE OF id, number, booking_id, kind, department, quantity, note, asked_at, asked_by, due_at, has_time ON guest_requests
BEGIN
  SELECT RAISE(ABORT, 'what was asked never changes');
END;
CREATE TRIGGER guest_requests_no_delete BEFORE DELETE ON guest_requests
BEGIN
  SELECT RAISE(ABORT, 'guest_requests is only added to');
END;

CREATE TABLE guest_request_steps (
  id         TEXT    PRIMARY KEY,
  request_id TEXT    NOT NULL REFERENCES guest_requests (id),
  kind       TEXT    NOT NULL CHECK (kind IN ('taken', 'no answer', 'done', 'not done')),
  done_at    INTEGER NOT NULL,
  done_by    TEXT    NOT NULL REFERENCES staff (id),
  note       TEXT    NOT NULL
);
CREATE INDEX guest_request_steps_request ON guest_request_steps (request_id);
CREATE TRIGGER guest_request_steps_no_update BEFORE UPDATE ON guest_request_steps
BEGIN
  SELECT RAISE(ABORT, 'guest_request_steps is only added to');
END;
CREATE TRIGGER guest_request_steps_no_delete BEFORE DELETE ON guest_request_steps
BEGIN
  SELECT RAISE(ABORT, 'guest_request_steps is only added to');
END;

-- The pieces of a laundry, at the price and with the VAT that the guest was told. Each has one line on the bill at most.
CREATE TABLE laundry_pieces (
  request_id TEXT    NOT NULL REFERENCES guest_requests (id),
  item       TEXT    NOT NULL,
  quantity   INTEGER NOT NULL CHECK (quantity > 0),
  unit_kobo  INTEGER NOT NULL CHECK (unit_kobo > 0),
  vat_kobo   INTEGER NOT NULL CHECK (vat_kobo >= 0),
  entry_id   TEXT    UNIQUE REFERENCES folio_entries (id),
  PRIMARY KEY (request_id, item)
) WITHOUT ROWID;
CREATE TRIGGER laundry_pieces_charged_once BEFORE UPDATE ON laundry_pieces WHEN OLD.entry_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'laundry is charged once');
END;
CREATE TRIGGER laundry_pieces_same BEFORE UPDATE OF request_id, item, quantity, unit_kobo, vat_kobo ON laundry_pieces
BEGIN
  SELECT RAISE(ABORT, 'what was asked never changes');
END;
CREATE TRIGGER laundry_pieces_no_delete BEFORE DELETE ON laundry_pieces
BEGIN
  SELECT RAISE(ABORT, 'laundry_pieces is only added to');
END;

CREATE TABLE found_items (
  id          TEXT    PRIMARY KEY,
  number      TEXT    NOT NULL UNIQUE,
  description TEXT    NOT NULL,
  category    TEXT    NOT NULL,
  room_id     TEXT    REFERENCES rooms (id),
  area        TEXT    NOT NULL,
  -- Who had the room last. It is a guess.
  booking_id  TEXT    REFERENCES bookings (id),
  found_at    INTEGER NOT NULL,
  found_by    TEXT    NOT NULL REFERENCES staff (id),
  logged_at   INTEGER NOT NULL,
  logged_by   TEXT    NOT NULL REFERENCES staff (id),
  CHECK ((room_id IS NULL) <> (area = ''))
);
CREATE INDEX found_items_booking ON found_items (booking_id);
CREATE TRIGGER found_items_no_update BEFORE UPDATE ON found_items
BEGIN
  SELECT RAISE(ABORT, 'found_items is only added to');
END;
CREATE TRIGGER found_items_no_delete BEFORE DELETE ON found_items
BEGIN
  SELECT RAISE(ABORT, 'found_items is only added to');
END;

-- Whether it is valuable. The last one counts.
CREATE TABLE found_item_values (
  id          TEXT    PRIMARY KEY,
  item_id     TEXT    NOT NULL REFERENCES found_items (id),
  is_valuable INTEGER NOT NULL CHECK (is_valuable IN (0, 1)),
  reason      TEXT    NOT NULL,
  said_at     INTEGER NOT NULL,
  said_by     TEXT    NOT NULL REFERENCES staff (id)
);
CREATE INDEX found_item_values_item ON found_item_values (item_id);
CREATE TRIGGER found_item_values_no_update BEFORE UPDATE ON found_item_values
BEGIN
  SELECT RAISE(ABORT, 'found_item_values is only added to');
END;
CREATE TRIGGER found_item_values_no_delete BEFORE DELETE ON found_item_values
BEGIN
  SELECT RAISE(ABORT, 'found_item_values is only added to');
END;

-- What someone wants to do with it in front of a witness. It is done when the witness confirms it.
CREATE TABLE found_item_asks (
  id         TEXT    PRIMARY KEY,
  item_id    TEXT    NOT NULL REFERENCES found_items (id),
  -- The step that is then added.
  step       TEXT    NOT NULL,
  asked_at   INTEGER NOT NULL,
  asked_by   TEXT    NOT NULL REFERENCES staff (id),
  witness    TEXT    NOT NULL REFERENCES staff (id),
  status     TEXT    NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'confirmed', 'declined', 'replaced')),
  ended_at   INTEGER,
  CHECK (witness <> asked_by),
  CHECK ((status = 'waiting') = (ended_at IS NULL))
);
CREATE UNIQUE INDEX found_item_asks_waiting ON found_item_asks (item_id) WHERE status = 'waiting';
CREATE TRIGGER found_item_asks_answered_once BEFORE UPDATE ON found_item_asks WHEN OLD.status <> 'waiting'
BEGIN
  SELECT RAISE(ABORT, 'a witness answers once');
END;
CREATE TRIGGER found_item_asks_same BEFORE UPDATE OF id, item_id, step, asked_at, asked_by, witness ON found_item_asks
BEGIN
  SELECT RAISE(ABORT, 'what was asked never changes');
END;
CREATE TRIGGER found_item_asks_no_delete BEFORE DELETE ON found_item_asks
BEGIN
  SELECT RAISE(ABORT, 'found_item_asks is only added to');
END;

-- Where it is kept, and what became of it. The last one says how it is now.
CREATE TABLE found_item_steps (
  id           TEXT    PRIMARY KEY,
  item_id      TEXT    NOT NULL REFERENCES found_items (id),
  kind         TEXT    NOT NULL CHECK (kind IN ('kept', 'returned', 'sent', 'thrown away')),
  done_at      INTEGER NOT NULL,
  done_by      TEXT    NOT NULL REFERENCES staff (id),
  witness      TEXT    REFERENCES staff (id),
  storage      TEXT,
  to_name      TEXT,
  to_phone     TEXT,
  id_type      TEXT,
  id_last_four TEXT    CHECK (length(id_last_four) = 4),
  address      TEXT,
  reason       TEXT,
  CHECK (witness <> done_by),
  CHECK ((kind = 'kept') = (storage IS NOT NULL)),
  CHECK ((kind IN ('returned', 'sent')) = (to_name IS NOT NULL AND to_phone IS NOT NULL)),
  CHECK ((kind = 'returned') = (id_type IS NOT NULL AND id_last_four IS NOT NULL)),
  CHECK ((kind = 'sent') = (address IS NOT NULL)),
  CHECK ((kind = 'thrown away') = (reason IS NOT NULL))
);
CREATE INDEX found_item_steps_item ON found_item_steps (item_id);
CREATE TRIGGER found_item_steps_after_end BEFORE INSERT ON found_item_steps
WHEN EXISTS (SELECT 1 FROM found_item_steps WHERE item_id = NEW.item_id AND kind <> 'kept')
BEGIN
  SELECT RAISE(ABORT, 'it is no longer here');
END;
CREATE TRIGGER found_item_steps_no_update BEFORE UPDATE ON found_item_steps
BEGIN
  SELECT RAISE(ABORT, 'found_item_steps is only added to');
END;
CREATE TRIGGER found_item_steps_no_delete BEFORE DELETE ON found_item_steps
BEGIN
  SELECT RAISE(ABORT, 'found_item_steps is only added to');
END;
